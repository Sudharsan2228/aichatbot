import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cpus, freemem, totalmem } from 'node:os'
import { statfs } from 'node:fs/promises'
import type { HardwareAssessment } from '../shared/types'

const execFileAsync = promisify(execFile)

export async function assessHardware(storagePath: string): Promise<HardwareAssessment> {
  const cpu = cpus()
  let gpuModel: string | null = null
  let gpuVramBytes: number | null = null
let availableGpuVramBytes: number | null = null
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
    ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits'],
      { windowsHide: true, timeout: 1_500, encoding: 'utf8' }
    )
  const [name, memory, freeMemory] = stdout.trim().split(/,\s*/, 3)
    if (name) gpuModel = name
    const memoryMiB = Number.parseInt(memory ?? '', 10)
    if (Number.isFinite(memoryMiB)) gpuVramBytes = memoryMiB * 1024 * 1024
  const freeMemoryMiB = Number.parseInt(freeMemory ?? '', 10)
  if (Number.isFinite(freeMemoryMiB)) availableGpuVramBytes = freeMemoryMiB * 1024 * 1024
  } catch {
    // NVIDIA tools are optional. CPU inference remains the supported baseline.
  }

  let availableStorageBytes: number | null = null
  try {
    const disk = await statfs(storagePath)
    availableStorageBytes = Number(disk.bavail) * Number(disk.bsize)
  } catch {
    // Storage may not be queryable on all supported Windows configurations.
  }

  return {
    cpuModel: cpu[0]?.model ?? 'Unknown CPU',
    cpuThreads: cpu.length,
    totalMemoryBytes: totalmem(),
    availableMemoryBytes: freemem(),
    availableStorageBytes,
    gpuModel,
    gpuVramBytes,
    acceleration: gpuModel && availableGpuVramBytes !== null && availableGpuVramBytes >= 2.5 * 1024 ** 3
      ? 'vulkan'
      : 'cpu'
  }
}
