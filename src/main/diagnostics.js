const { app } = require('electron');

function toMB(kbOrBytes, isKB = false) {
  if (!kbOrBytes || isNaN(kbOrBytes)) return 0;
  return Number((isKB ? kbOrBytes / 1024 : kbOrBytes / (1024 * 1024)).toFixed(2));
}

/**
 * Collects sanitized Electron process & memory diagnostics using:
 * - app.getAppMetrics()
 * - process.getProcessMemoryInfo()
 * - process.getHeapStatistics()
 * (Renderer adds process.getBlinkMemoryInfo() + renderer heap/memory info)
 *
 * Contains NO sensitive network data (no IPs, domains, tokens, or configs).
 */
async function collectMainDiagnostics() {
  const metrics = app.getAppMetrics();
  const processes = metrics.map((m) => ({
    type: m.type,
    name: m.name || m.type,
    pid: m.pid,
    workingSetMB: toMB(m.memory?.workingSetSize, true),
    peakWorkingSetMB: toMB(m.memory?.peakWorkingSetSize, true),
    privateMB: toMB(m.memory?.privateBytes, true),
    cpuPercent: Number((m.cpu?.percentCPUUsage || 0).toFixed(1))
  }));

  const totalWorkingSetMB = Number(
    processes.reduce((acc, p) => acc + p.workingSetMB, 0).toFixed(2)
  );
  const totalPrivateMB = Number(
    processes.reduce((acc, p) => acc + p.privateMB, 0).toFixed(2)
  );

  let mainMemInfo = null;
  try {
    const info = await process.getProcessMemoryInfo();
    mainMemInfo = {
      privateMB: toMB(info.private, true),
      residentSetMB: toMB(info.residentSet, true),
      sharedMB: toMB(info.shared, true)
    };
  } catch {}

  let mainHeap = null;
  try {
    const h = process.getHeapStatistics();
    mainHeap = {
      usedHeapMB: toMB(h.usedHeapSize, true),
      totalHeapMB: toMB(h.totalHeapSize, true),
      heapLimitMB: toMB(h.heapSizeLimit, true)
    };
  } catch {}

  return {
    timestamp: new Date().toISOString(),
    totalWorkingSetMB,
    totalPrivateMB,
    processes,
    mainProcess: {
      pid: process.pid,
      memory: mainMemInfo,
      heap: mainHeap
    }
  };
}

module.exports = { collectMainDiagnostics };
