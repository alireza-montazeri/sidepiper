import { format } from 'node:util';
import { onTestFinished, vi } from 'vitest';

/** Collects everything this process prints until the test ends. Call the result to read it. */
export function captureOutput(): () => string {
  let printed = '';
  const spies = [
    ...(['debug', 'error', 'info', 'log', 'warn'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
        printed += `${format(...parts)}\n`;
      }),
    ),
    ...[process.stdout, process.stderr].map((stream) =>
      vi.spyOn(stream, 'write').mockImplementation((chunk) => {
        printed += String(chunk);
        return true;
      }),
    ),
  ];
  onTestFinished(() => {
    for (const spy of spies) spy.mockRestore();
  });
  return () => printed;
}
