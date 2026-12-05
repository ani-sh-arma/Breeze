import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';

export interface ProcessMetricSnapshot {
  pid: number;
  type: string;
  cpuPercent: number;
  workingSetMB: number;
  privateMemoryMB: number;
}

export interface PerfSnapshot {
  timestamp: string;
  uptimeSec: number;
  marksMs: Record<string, number>;
  mainRssMB: number;
  mainHeapUsedMB: number;
  totalWorkingSetMB: number;
  totalCpuPercent: number;
  processCount: number;
  processes: ProcessMetricSnapshot[];
  eventLoop: {
    meanMs: number;
    p95Ms: number;
    maxMs: number;
  };
  tabs?: {
    total: number;
    awake: number;
    sleeping: number;
  };
  reportPath: string;
}

export interface BenchSuiteResult {
  startedAt: string;
  durationMs: number;
  tabsCreated: number;
  avgTabOpenMs: number;
  tabSwitchMs: number;
  relayoutPassMs: number;
  switcherStepMs: number;
  beforeMemoryMB: number;
  afterMemoryMB: number;
  memoryDeltaMB: number;
  reportPath: string;
}

export class PerfTracker {
  private readonly startTime = performance.now();
  private marks: Record<string, number> = {};
  private loopHistogram = monitorEventLoopDelay({ resolution: 10 });
  readonly reportPath = path.join(os.tmpdir(), 'search-perf-report.json');

  constructor() {
    this.loopHistogram.enable();
    this.mark('tracker_init');
  }

  mark(name: string): void {
    if (name in this.marks) return;
    this.marks[name] = Math.round((performance.now() - this.startTime) * 10) / 10;
  }

  collect(
    electronApp?: {
      getAppMetrics(): Array<{
        pid: number;
        type: string;
        cpu: { percentCPUUsage: number };
        memory: { workingSetSize: number; privateBytes?: number };
      }>;
    },
    tabsSummary?: { total: number; awake: number; sleeping: number }
  ): PerfSnapshot {
    const mem = process.memoryUsage();
    const rawMetrics = electronApp ? electronApp.getAppMetrics() : [];
    const processes: ProcessMetricSnapshot[] = rawMetrics.map((m) => ({
      pid: m.pid,
      type: m.type,
      cpuPercent: Math.round((m.cpu?.percentCPUUsage ?? 0) * 10) / 10,
      workingSetMB: Math.round(((m.memory?.workingSetSize ?? 0) / 1024) * 10) / 10,
      privateMemoryMB: Math.round(((m.memory?.privateBytes ?? 0) / 1024) * 10) / 10,
    }));

    const totalWorkingSetMB =
      processes.length > 0
        ? Math.round(processes.reduce((s, p) => s + p.workingSetMB, 0) * 10) / 10
        : Math.round((mem.rss / (1024 * 1024)) * 10) / 10;

    const totalCpuPercent =
      Math.round(processes.reduce((s, p) => s + p.cpuPercent, 0) * 10) / 10;

    const toMs = (ns: number) => Math.round((Number.isFinite(ns) ? ns / 1e6 : 0) * 100) / 100;

    return {
      timestamp: new Date().toISOString(),
      uptimeSec: Math.round(process.uptime() * 10) / 10,
      marksMs: { ...this.marks },
      mainRssMB: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      mainHeapUsedMB: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      totalWorkingSetMB,
      totalCpuPercent,
      processCount: processes.length || 1,
      processes,
      eventLoop: {
        meanMs: toMs(this.loopHistogram.mean),
        p95Ms: toMs(this.loopHistogram.percentile(95)),
        maxMs: toMs(this.loopHistogram.max),
      },
      tabs: tabsSummary,
      reportPath: this.reportPath,
    };
  }

  saveReport(data: unknown): void {
    try {
      fs.writeFileSync(this.reportPath, JSON.stringify(data, null, 2), 'utf8');
    } catch {
      // ignore report write errors
    }
  }
}

export const perfTracker = new PerfTracker();
