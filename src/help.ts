/**
 * In-app help (HELP-01): a short, plain-language how-to for every screen, and printable guides
 * built from the same text. This file has the shape and the guide builder, shared by both apps.
 *
 * Where the help text lives (one registry per app):
 *  - the register: `help-register.ts` here in shared (the back office prints the staff quick-start
 *    from it, and the register needs it offline);
 *  - the back office: `backoffice/src/help/registry.ts`.
 * When you change a screen, change its help in the same commit (see "Keep help current" in the
 * pos briefing). Tests in each app check every screen has help.
 */

export interface HelpTask {
  /** Stable id (guides refer to it). */
  id: string;
  title: string;
  /** Short steps, in order, as the screen says them (button names in the screen's own words). */
  steps: string[];
}

export interface HelpTopic {
  /** The screen or page id it belongs to. */
  id: string;
  title: string;
  /** What the screen is for: one or two sentences. */
  purpose: string;
  /** The everyday tasks, step by step: 3 to 5. */
  tasks: HelpTask[];
  /** Where things are on the screen. */
  where?: string[];
  /** What needs a manager (or an admin). */
  manager?: string[];
  /** Other topics worth reading next (ids in the same registry). */
  related?: string[];
}

/** A printable guide: tasks picked from the topics, in the order a new person needs them. */
export interface HelpGuide {
  id: string;
  title: string;
  intro: string;
  sections: { heading: string; topic: string; tasks: string[] }[];
  /** A closing line (e.g. who to ask). */
  footer?: string;
}

export interface BuiltGuide {
  id: string;
  title: string;
  intro: string;
  sections: { heading: string; tasks: HelpTask[] }[];
  footer?: string;
}

/** The guide with its tasks filled in from the topics (throws on a missing topic or task). */
export function buildGuide(guide: HelpGuide, topics: readonly HelpTopic[]): BuiltGuide {
  const byId = new Map(topics.map((t) => [t.id, t]));
  return {
    id: guide.id,
    title: guide.title,
    intro: guide.intro,
    ...(guide.footer !== undefined && { footer: guide.footer }),
    sections: guide.sections.map((s) => {
      const topic = byId.get(s.topic);
      if (!topic) throw new Error(`Help guide "${guide.id}": no help topic "${s.topic}"`);
      return {
        heading: s.heading,
        tasks: s.tasks.map((id) => {
          const task = topic.tasks.find((t) => t.id === id);
          if (!task) throw new Error(`Help guide "${guide.id}": topic "${s.topic}" has no task "${id}"`);
          return task;
        }),
      };
    }),
  };
}

/**
 * Problems in a help registry, for tests: duplicate ids, a topic with fewer than 3 or more than 5
 * tasks, empty text, links and guide entries that point nowhere. Empty list = fine.
 */
export function checkHelp(topics: readonly HelpTopic[], guides: readonly HelpGuide[] = []): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const t of topics) {
    if (ids.has(t.id)) problems.push(`duplicate topic "${t.id}"`);
    ids.add(t.id);
    if (!t.title.trim() || !t.purpose.trim()) problems.push(`"${t.id}": needs a title and a purpose`);
    if (t.tasks.length < 3 || t.tasks.length > 5) problems.push(`"${t.id}": has ${t.tasks.length} tasks (keep 3 to 5 everyday tasks)`);
    const taskIds = new Set<string>();
    for (const task of t.tasks) {
      if (taskIds.has(task.id)) problems.push(`"${t.id}": duplicate task "${task.id}"`);
      taskIds.add(task.id);
      if (!task.title.trim() || !task.steps.length || task.steps.some((s) => !s.trim())) problems.push(`"${t.id}/${task.id}": needs a title and steps`);
    }
  }
  for (const t of topics) for (const r of t.related ?? []) if (!ids.has(r)) problems.push(`"${t.id}": related topic "${r}" does not exist`);
  for (const g of guides) {
    try {
      buildGuide(g, topics);
    } catch (e) {
      problems.push((e as Error).message);
    }
  }
  return problems;
}
