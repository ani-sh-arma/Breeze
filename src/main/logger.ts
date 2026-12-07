import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'CRASH';

const MAX_LOG_BYTES = 5 * 1024 * 1024;

function resolveLogFilePath(): string {
  if (process.env.BREEZE_LOG_FILE || process.env.SEARCH_LOG_FILE) {
    return process.env.BREEZE_LOG_FILE || process.env.SEARCH_LOG_FILE!;
  }
  if (process.env.BREEZE_PROBE || process.env.SEARCH_PROBE) {
    return path.join(os.tmpdir(), 'breeze-browser-probe.log');
  }
  return path.join(os.tmpdir(), 'breeze-browser.log');
}

function safeSerialize(data: unknown): string {
  if (data === undefined) return '';
  if (data instanceof Error) {
    return ` ${data.name}: ${data.message}${data.stack ? `\n${data.stack}` : ''}`;
  }
  try {
    return ` ${JSON.stringify(data)}`;
  } catch {
    return ` ${String(data)}`;
  }
}

export class BrowserLogger {
  readonly logPath: string;
  private initialized = false;

  constructor(overridePath?: string) {
    this.logPath = overridePath ?? resolveLogFilePath();
  }

  private ensureInit(): void {
    if (this.initialized) return;
    this.initialized = true;
    try {
      fs.mkdirSync(path.dirname(this.logPath), { recursive: true });
      if (fs.existsSync(this.logPath)) {
        const st = fs.statSync(this.logPath);
        if (st.size > MAX_LOG_BYTES) {
          const prev = `${this.logPath}.prev`;
          try {
            fs.renameSync(this.logPath, prev);
          } catch {
            // ignore rotation error
          }
        }
      }
      const header = [
        '============================================================',
        `Breeze session start: ${new Date().toISOString()} pid=${process.pid}`,
        `Platform=${process.platform} arch=${process.arch} node=${process.version} electron=${process.versions.electron ?? 'n/a'} chrome=${process.versions.chrome ?? 'n/a'}`,
        `Env: XDG_SESSION_TYPE=${process.env.XDG_SESSION_TYPE ?? ''} WAYLAND_DISPLAY=${process.env.WAYLAND_DISPLAY ?? ''} DISPLAY=${process.env.DISPLAY ?? ''} XDG_CURRENT_DESKTOP=${process.env.XDG_CURRENT_DESKTOP ?? ''}`,
        `Args: ${JSON.stringify(process.argv)}`,
        '============================================================',
      ].join('\n');
      fs.appendFileSync(this.logPath, `${header}\n`, 'utf8');
    } catch {
      // Never crash browser due to log file write issues
    }
  }

  write(level: LogLevel, category: string, message: string, data?: unknown): void {
    this.ensureInit();
    const line = `[${new Date().toISOString()}] [${level}] [${category}] ${message}${safeSerialize(data)}\n`;
    try {
      fs.appendFileSync(this.logPath, line, 'utf8');
    } catch {
      // ignore
    }
  }

  info(category: string, message: string, data?: unknown): void {
    this.write('INFO', category, message, data);
  }

  warn(category: string, message: string, data?: unknown): void {
    this.write('WARN', category, message, data);
  }

  error(category: string, message: string, data?: unknown): void {
    this.write('ERROR', category, message, data);
  }

  crash(category: string, message: string, data?: unknown): void {
    this.write('CRASH', category, message, data);
  }

  installProcessHandlers(electronApp?: {
    on(event: string, listener: (...args: any[]) => void): void;
  }): void {
    this.ensureInit();

    process.on('uncaughtException', (err) => {
      this.crash('process', 'uncaughtException', err);
    });
    process.on('unhandledRejection', (reason) => {
      this.error('process', 'unhandledRejection', reason);
    });
    process.on('exit', (code) => {
      this.info('process', `process exiting with code ${code}`);
    });

    const origError = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      this.error('console.error', args.map((a) => (a instanceof Error ? a.stack || a.message : String(a))).join(' '));
      origError(...args);
    };
    const origWarn = console.warn.bind(console);
    console.warn = (...args: unknown[]) => {
      this.warn('console.warn', args.map((a) => String(a)).join(' '));
      origWarn(...args);
    };

    if (electronApp) {
      electronApp.on('render-process-gone', (_e, wc, details) => {
        this.crash('electron', 'render-process-gone', {
          wcId: wc?.id,
          url: wc?.getURL?.(),
          reason: details?.reason,
          exitCode: details?.exitCode,
        });
      });
      electronApp.on('child-process-gone', (_e, details) => {
        this.crash('electron', 'child-process-gone', details);
      });
    }
  }
}

export const logger = new BrowserLogger();
