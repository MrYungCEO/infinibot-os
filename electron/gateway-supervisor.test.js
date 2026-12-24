import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGatewaySupervisor } = require('./gateway-supervisor.js');

function rig(over = {}) {
  const state = { supervise: true, owned: false, healthy: true, restarts: 0, ...over };
  const sup = createGatewaySupervisor({
    shouldSupervise: () => state.supervise,
    isOwnedProcessAlive: () => state.owned,
    isHealthy: async () => state.healthy,
    restart: vi.fn(async () => { state.restarts += 1; state.owned = true; state.healthy = true; }),
    failuresBeforeRestart: 3,
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {},
  });
  return { sup, state };
}

describe('gateway supervisor (satellite never stays offline)', () => {
  it('restarts an ADOPTED gateway that was killed (the TEST LAPTOP 2026-12-11 outage)', async () => {
    // Boot adopted a healthy gateway: no child handle (owned=false).
    const { sup, state } = rig({ owned: false, healthy: true });
    expect((await sup.tick()).action).toBe('healthy');
    // Remote kill of launcher + gateway: the port stops answering.
    state.healthy = false;
    expect((await sup.tick()).action).toBe('waiting');
    expect((await sup.tick()).action).toBe('waiting');
    expect((await sup.tick()).action).toBe('restarted');
    expect(state.restarts).toBe(1);
    // The respawned child is owned now; the supervisor leaves it to its exit handler.
    expect((await sup.tick()).action).toBe('owned');
  });

  it('kick() (app opened again) restarts after a single failed probe', async () => {
    const { sup, state } = rig({ healthy: false });
    expect((await sup.kick()).action).toBe('restarted');
    expect(state.restarts).toBe(1);
  });

  it('a busy gateway that misses one probe is not restarted', async () => {
    const { sup, state } = rig({ healthy: false });
    expect((await sup.tick()).action).toBe('waiting');
    state.healthy = true;
    expect((await sup.tick()).action).toBe('healthy');
    state.healthy = false;
    expect((await sup.tick()).action).toBe('waiting');
    expect(state.restarts).toBe(0);
  });

  it('never restarts after the user pressed Disconnect / is quitting', async () => {
    const { sup, state } = rig({ healthy: false, supervise: false });
    for (let i = 0; i < 5; i++) expect((await sup.tick()).action).toBe('idle');
    expect((await sup.kick()).action).toBe('idle');
    expect(state.restarts).toBe(0);
  });

  it('does not double-restart when ticks overlap', async () => {
    let release;
    const state = { restarts: 0 };
    const sup = createGatewaySupervisor({
      shouldSupervise: () => true,
      isOwnedProcessAlive: () => false,
      isHealthy: async () => false,
      restart: () => new Promise((r) => { state.restarts += 1; release = r; }),
      failuresBeforeRestart: 1,
      setIntervalFn: () => ({}),
      clearIntervalFn: () => {},
    });
    const first = sup.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect((await sup.tick()).action).toBe('restarting');
    release();
    expect((await first).action).toBe('restarted');
    expect(state.restarts).toBe(1);
  });
});
