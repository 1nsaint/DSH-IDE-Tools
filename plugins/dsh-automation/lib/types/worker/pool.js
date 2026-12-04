/** Single-process parallel Worker slots with independent fenced lease ownership. */
import { hostname } from 'node:os';
import { AutomationWorker } from "../worker.js";
export class AutomationWorkerPool {
    workers;
    constructor(ctx, automation, options, log) {
        if (!Number.isSafeInteger(options.slots) || options.slots < 1 || options.slots > 64) {
            throw new Error('automation Worker slots must be an integer between 1 and 64');
        }
        const baseId = options.workerId ?? `${hostname()}:${process.pid}`;
        this.workers = Array.from({ length: options.slots }, (_, index) => new AutomationWorker(ctx, automation, { ...options, workerId: `${baseId}/slot-${index + 1}` }, log));
    }
    async runOnce() {
        const results = await Promise.all(this.workers.map(async (worker) => await worker.runOnce()));
        return {
            recovered: results.reduce((total, result) => total + result.recovered, 0),
            claimedRunIds: results.flatMap(result => result.claimedRunId === undefined ? [] : [result.claimedRunId]),
        };
    }
    start() {
        const stop = this.workers.map(worker => worker.start());
        return async () => { await Promise.all(stop.map(async (dispose) => await dispose())); };
    }
}
//# sourceMappingURL=pool.js.map