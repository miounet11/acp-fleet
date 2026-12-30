export interface DagTaskRef {
  id: string;
  dependsOn?: string[];
}

export type DagStatusMap = Record<string, string | undefined>;

const FAILED_STATUSES = new Set([
  "failed",
  "timeout",
  "scope_violation",
  "verify_failed",
  "cancelled",
  "needs_revision",
]);

export function normalizeDependsOn(task: Record<string, unknown>): string[] {
  const raw = task.dependsOn ?? task.depends_on;
  const values = Array.isArray(raw) ? raw : typeof raw === "string" && raw.trim() ? [raw] : [];
  return [...new Set(values.map((item) => String(item).trim()).filter(Boolean))];
}

export function findCycle(tasks: DagTaskRef[]): string[] | null {
  const graph = new Map(tasks.map((task) => [task.id, task.dependsOn ?? []]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  const dfs = (id: string): string[] | null => {
    if (visiting.has(id)) {
      const start = stack.indexOf(id);
      return [...stack.slice(start), id];
    }
    if (visited.has(id)) return null;
    visiting.add(id);
    stack.push(id);
    for (const dep of graph.get(id) ?? []) {
      const cycle = dfs(dep);
      if (cycle) return cycle;
    }
    stack.pop();
    visiting.delete(id);
    visited.add(id);
    return null;
  };

  for (const task of tasks) {
    const cycle = dfs(task.id);
    if (cycle) return cycle;
  }
  return null;
}

export function validateDag(tasks: DagTaskRef[]): void {
  const seen = new Set<string>();
  for (const task of tasks) {
    if (!task.id) throw new Error("任务 id 不能为空");
    if (seen.has(task.id)) throw new Error(`重复的任务 id: ${task.id}`);
    seen.add(task.id);
  }
  for (const task of tasks) {
    for (const dep of task.dependsOn ?? []) {
      if (dep === task.id) throw new Error(`检测到循环依赖: ${task.id} -> ${task.id}`);
      if (!seen.has(dep)) throw new Error(`任务 ${task.id} 依赖了不存在的任务 ${dep}`);
    }
  }
  const cycle = findCycle(tasks);
  if (cycle) throw new Error(`检测到循环依赖: ${cycle.join(" -> ")}`);
}

export function computeWaves(tasks: DagTaskRef[]): Record<string, number> {
  validateDag(tasks);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const waves: Record<string, number> = {};

  const waveOf = (id: string): number => {
    const cached = waves[id];
    if (cached !== undefined) return cached;
    const deps = byId.get(id)?.dependsOn ?? [];
    const wave = deps.length === 0 ? 0 : 1 + Math.max(...deps.map((dep) => waveOf(dep)));
    waves[id] = wave;
    return wave;
  };

  for (const task of tasks) waveOf(task.id);
  return waves;
}

export function isFailedStatus(status: string | undefined): boolean {
  return Boolean(status && FAILED_STATUSES.has(status));
}

export function findBlocker(
  task: DagTaskRef,
  statusById: DagStatusMap,
  blockedById: Record<string, string | undefined> = {},
): string | undefined {
  for (const dep of task.dependsOn ?? []) {
    const status = statusById[dep];
    if (isFailedStatus(status)) return dep;
    if (status === "blocked") return blockedById[dep] || dep;
  }
  return undefined;
}

export function readyTaskIds(tasks: DagTaskRef[], statusById: DagStatusMap): string[] {
  return tasks
    .filter((task) => {
      const status = statusById[task.id];
      if (status === "succeeded" || status === "running" || status === "blocked") return false;
      return (task.dependsOn ?? []).every((dep) => statusById[dep] === "succeeded");
    })
    .map((task) => task.id);
}

export function dependentsOf(tasks: DagTaskRef[], taskId: string): string[] {
  const direct = new Map<string, string[]>();
  for (const task of tasks) {
    for (const dep of task.dependsOn ?? []) {
      direct.set(dep, [...(direct.get(dep) ?? []), task.id]);
    }
  }
  const out: string[] = [];
  const queue = [...(direct.get(taskId) ?? [])];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || seen.has(current)) continue;
    seen.add(current);
    out.push(current);
    queue.push(...(direct.get(current) ?? []));
  }
  return out;
}
