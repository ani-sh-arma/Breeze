import fs from 'node:fs';
import net from 'node:net';
import { Store } from './store';

export interface BenchHandler {
  handle(cmd: Record<string, unknown>): Promise<Record<string, unknown>>;
}

/**
 * Unix domain socket IPC (Bench.swift port):
 * Allows `./bench` scripts to drive tabs, inspect state, take screenshots,
 * and test SearchLinux without touching the user's real session.
 */
export class BenchServer {
  private server: net.Server | null = null;
  readonly socketPath: string;

  constructor(
    store: Store,
    private readonly handler: BenchHandler
  ) {
    this.socketPath = store.file('bench.sock');
  }

  start(): void {
    if (this.server) return;
    if (fs.existsSync(this.socketPath)) {
      try {
        fs.unlinkSync(this.socketPath);
      } catch {
        // ignore
      }
    }

    this.server = net.createServer((socket) => {
      let buffer = '';
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let idx: number;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line) continue;
          void this.dispatch(line, socket);
        }
      });
    });

    this.server.listen(this.socketPath, () => {
      try {
        fs.chmodSync(this.socketPath, 0o600);
      } catch {
        // ignore
      }
    });
  }

  private async dispatch(line: string, socket: net.Socket): Promise<void> {
    try {
      const cmd = JSON.parse(line) as Record<string, unknown>;
      const res = await this.handler.handle(cmd);
      socket.write(`${JSON.stringify(res)}\n`);
    } catch (err) {
      socket.write(`${JSON.stringify({ ok: false, error: String(err) })}\n`);
    }
  }

  stop(): void {
    this.server?.close();
    this.server = null;
    try {
      if (fs.existsSync(this.socketPath)) fs.unlinkSync(this.socketPath);
    } catch {
      // ignore
    }
  }
}
