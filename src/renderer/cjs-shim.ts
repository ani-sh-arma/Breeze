// CommonJS global shim required by tsc-compiled renderer bundle under strict CSP (no inline scripts).
(window as unknown as { exports: Record<string, unknown> }).exports = {};
