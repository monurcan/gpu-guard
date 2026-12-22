// GPU inspection and killing. No Slack or MCP code here, so it can be tested on its own.
import { existsSync, readFileSync } from 'node:fs'

export type Gpu = { index: string; uuid: string; name: string; memUsed: number; memTotal: number; util: number }
export type GpuProc = { gpuUuid: string; pid: number; name: string; memMiB: number; uid: number | null; cmd: string }

async function run(cmd: string[]): Promise<string> {
  const p = Bun.spawn(cmd, { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()])
  if ((await p.exited) !== 0) throw new Error(`${cmd[0]} failed: ${err.trim() || out.trim()}`)
  return out
}

const csv = (out: string) =>
  out.split('\n').map(l => l.trim()).filter(Boolean).map(l => l.split(',').map(s => s.trim()))

const num = (s: string) => (Number.isFinite(Number(s)) ? Number(s) : 0)

function procUid(pid: number): number | null {
  try {
    const m = readFileSync(`/proc/${pid}/status`, 'utf8').match(/^Uid:\s+(\d+)/m)
    return m ? Number(m[1]) : null
  } catch { return null }
}

function procCmd(pid: number): string {
  try {
    const c = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ')
    return c.length > 160 ? c.slice(0, 157) + '...' : c
  } catch { return '' }
}

// /proc/<pid>/stat: "pid (comm) state ppid pgrp session ...". comm can contain spaces, so split after ')'.
function procStat(pid: number | 'self'): { state: string; pgrp: number; session: number } | null {
  try {
    const s = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const f = s.slice(s.lastIndexOf(')') + 2).split(' ')
    return { state: f[0], pgrp: Number(f[2]), session: Number(f[3]) }
  } catch { return null }
}

const SHELLS = new Set(['bash', 'zsh', 'sh', 'dash', 'fish', 'ksh', 'tcsh', 'csh', 'tmux: server', 'screen', 'login', 'sshd'])
function isShell(pid: number): boolean {
  try { return SHELLS.has(readFileSync(`/proc/${pid}/comm`, 'utf8').trim()) } catch { return false }
}

function alive(pid: number): boolean {
  if (!existsSync(`/proc/${pid}`)) return false
  return procStat(pid)?.state !== 'Z' // a zombie has already released its GPU memory
}

export async function snapshot(): Promise<{ gpus: Gpu[]; procs: GpuProc[] }> {
  const gpus = csv(await run(['nvidia-smi', '--query-gpu=index,uuid,name,memory.used,memory.total,utilization.gpu',
    '--format=csv,noheader,nounits'])).map(([index, uuid, name, used, total, util]) =>
    ({ index, uuid, name, memUsed: num(used), memTotal: num(total), util: num(util) }))
  const procs = csv(await run(['nvidia-smi', '--query-compute-apps=gpu_uuid,pid,process_name,used_memory',
    '--format=csv,noheader,nounits']))
    .filter(r => r.length >= 4 && /^\d+$/.test(r[1]))
    .map(r => {
      const pid = Number(r[1])
      return { gpuUuid: r[0], pid, name: r.slice(2, -1).join(','), memMiB: num(r[r.length - 1]), uid: procUid(pid), cmd: procCmd(pid) }
    })
  return { gpus, procs }
}

export function findGpu(gpus: Gpu[], id: string): Gpu {
  const g = gpus.find(g => g.index === id || g.uuid === id)
  if (!g) throw new Error(`GPU "${id}" not found. nvidia-smi shows: ${gpus.map(g => `${g.index} (${g.uuid})`).join(', ')}`)
  return g
}

export async function statusText(guarded: string): Promise<string> {
  const { gpus, procs } = await snapshot()
  const me = process.getuid!()
  return gpus.map(g => {
    const mark = g.index === guarded || g.uuid === guarded ? '  [the GPU you can free]' : ''
    const head = `GPU ${g.index} ${g.name}: ${g.memUsed}/${g.memTotal} MiB used, ${g.util}% util${mark}`
    const lines = procs.filter(p => p.gpuUuid === g.uuid).map(p =>
      `  pid ${p.pid} ${p.uid === me ? 'mine' : 'other user'} ${p.memMiB} MiB  ${p.cmd || p.name}`)
    return [head, ...(lines.length ? lines : ['  no processes'])].join('\n')
  }).join('\n')
}

export type FreeOptions = { gpu: string; graceSeconds: number; dryRun: boolean; killGroup: boolean }

export async function freeGpu(o: FreeOptions): Promise<string> {
  const { gpus, procs } = await snapshot()
  const gpu = findGpu(gpus, o.gpu)
  const me = process.getuid!()
  const onGpu = procs.filter(p => p.gpuUuid === gpu.uuid)
  const mine = onGpu.filter(p => p.uid === me)
  const others = onGpu.filter(p => p.uid !== me)
  const otherNote = others.length ? `\nNot touched (other users): ${others.map(p => `pid ${p.pid}`).join(', ')}` : ''

  if (!mine.length) return `GPU ${gpu.index} has none of your processes, nothing to stop.${otherNote}`

  const list = mine.map(p => `pid ${p.pid} (${p.memMiB} MiB) ${p.cmd || p.name}`).join('\n')
  if (o.dryRun) return `DRY RUN, nothing killed. Would stop on GPU ${gpu.index}:\n${list}${otherNote}`

  // Signal targets: each PID, or its whole process group when killGroup is on (catches torchrun parents etc.).
  // Never signal our own group, or a group led by a shell (that would take the shell down with it).
  const self = procStat('self')
  const targets = new Set<number>()
  for (const p of mine) {
    const st = procStat(p.pid)
    const groupOk = o.killGroup && st && st.pgrp !== self?.pgrp && !isShell(st.pgrp)
    targets.add(groupOk ? -st!.pgrp : p.pid)
  }
  const signal = (sig: NodeJS.Signals) => {
    for (const t of targets) { try { process.kill(t, sig) } catch { /* already gone */ } }
  }

  signal('SIGTERM')
  const deadline = Date.now() + o.graceSeconds * 1000
  while (Date.now() < deadline && mine.some(p => alive(p.pid))) await Bun.sleep(500)

  const termed = mine.filter(p => !alive(p.pid))
  const survivors = mine.filter(p => alive(p.pid))
  if (survivors.length) {
    signal('SIGKILL')
    const end = Date.now() + 5000
    while (Date.now() < end && survivors.some(p => alive(p.pid))) await Bun.sleep(250)
  }
  const stuck = mine.filter(p => alive(p.pid))

  const freed = mine.filter(p => !alive(p.pid)).reduce((s, p) => s + p.memMiB, 0)
  const out = [`Stopped ${mine.length - stuck.length} of ${mine.length} process(es) on GPU ${gpu.index}, about ${freed} MiB freed.`]
  for (const p of mine) {
    const how = stuck.includes(p) ? 'STILL RUNNING' : termed.includes(p) ? 'exited on SIGTERM' : 'SIGKILLed'
    out.push(`pid ${p.pid}: ${how}  ${p.cmd || p.name}`)
  }
  return out.join('\n') + otherNote
}
