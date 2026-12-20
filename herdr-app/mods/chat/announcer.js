// Screen-reader announcements for chat activity and completed responses
// (T3 Code's ThreadActivityAnnouncer.tsx): two polite live regions (`detail`
// and `status`), spacing activity labels by 2s and delaying them during
// assistant message speech by 50ms/char up to 15s. Pure JS (no GPUI imports).

export const ACTIVITY_GAP_MS = 2_000;
export const MESSAGE_HOLD_MS_PER_CHARACTER = 50;
export const MESSAGE_HOLD_MAX_MS = 15_000;

export function holdAfter(text) {
  return Math.min(MESSAGE_HOLD_MAX_MS, Math.max(ACTIVITY_GAP_MS, String(text ?? "").length * MESSAGE_HOLD_MS_PER_CHARACTER));
}

/** Combine multiple sentences landing in one tick into one announcement. */
export function asOneAnnouncement(texts) {
  return texts
    .filter(Boolean)
    .map((text, index, arr) => (index === arr.length - 1 || /[.!?:…]$/.test(text) ? text : `${text}.`))
    .join(" ");
}

/** Attach accessibility attributes defensively so older herdr-app builds keep working. */
export function withA11y(el, attrs) {
  if (!el || !attrs) return el;
  if (attrs.role && typeof el.role === "function") el = el.role(attrs.role);
  if (attrs.label && typeof el.aria_label === "function") el = el.aria_label(attrs.label);
  if (attrs.description && typeof el.aria_description === "function") el = el.aria_description(attrs.description);
  if (attrs.live && typeof el.aria_live === "function") el = el.aria_live(attrs.live);
  if (attrs.level != null && typeof el.aria_level === "function") el = el.aria_level(attrs.level);
  if (attrs.expanded != null && typeof el.aria_expanded === "function") el = el.aria_expanded(Boolean(attrs.expanded));
  return el;
}

function plainPreview(text, max = 300) {
  const s = String(text ?? "")
    .replace(/```[\s\S]*?```/g, " code block ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_~#>]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

function statusSentence(phase, dialog) {
  if (dialog?.method === "permission") return "Needs approval";
  if (dialog?.method === "questions" || dialog?.method === "select" || dialog?.method === "confirm") return "Needs input";
  if (phase === "compacting") return "Compacting conversation";
  if (phase === "working") return "Working";
  return null;
}

export class ThreadAnnouncer {
  /**
   * @param {{ now?: () => number, schedule?: ((ms: number, fn: () => void) => unknown) | null, onUpdate?: (() => void) | null }} [opts]
   */
  constructor({ now = () => Date.now(), schedule = null, onUpdate = null } = {}) {
    this.now = now;
    this.schedule = schedule;
    this.onUpdate = onUpdate;
    this.sessionKey = null;
    this.seenAssistants = new Set();
    this.lastPhase = null;
    this.lastDialog = null;
    this.lastActivity = null;
    this.quietUntil = 0;
    this.waiting = null; // { label, gen }
    this.waitGen = 0;
    this.detailText = "";
    this.statusText = "";
    this.history = []; // recent announcements for diagnostics/tests
  }

  reset(sessionKey = null) {
    this.sessionKey = sessionKey;
    this.seenAssistants.clear();
    this.lastPhase = null;
    this.lastDialog = null;
    this.lastActivity = null;
    this.quietUntil = 0;
    this.waiting = null;
    this.waitGen++;
    this.detailText = "";
    this.statusText = "";
  }

  seed(sessionKey, items, state) {
    this.reset(sessionKey);
    for (const it of items ?? []) {
      if (it.kind === "assistant" && !it.parent && !it.streaming && it.text?.trim()) {
        this.seenAssistants.add(it.id);
      }
    }
    this.order = [...(state?.queue?.steeringIds ?? []), ...(state?.queue?.followUpIds ?? [])];
    this.queueSize = (state?.queue?.steering?.length ?? 0) + (state?.queue?.followUp?.length ?? 0);
    this.lastPhase = state?.phase ?? "idle";
    this.lastDialog = state?.dialog?.id ?? state?.dialog?.method ?? null;
  }

  emit(channel, text, quietMs = 0) {
    if (!text) return;
    if (channel === "detail") this.detailText = text;
    else this.statusText = text;
    if (quietMs > 0) this.quietUntil = Math.max(this.quietUntil, this.now() + quietMs);
    this.history.push({ at: this.now(), channel, text });
    if (this.history.length > 30) this.history.shift();
    this.onUpdate?.();
  }

  /**
   * Observe current timeline state after a state/item update.
   * @param {{ sessionKey: string | null, items: readonly any[], state: any, speaker?: string, activityLabel?: string | null }} input
   * Returns `{ detail, status }` written synchronously (if any).
   */
  observe({ sessionKey, items, state, speaker = "Assistant", activityLabel = null }) {
    if (!sessionKey) return { detail: null, status: null };
    if (this.sessionKey !== sessionKey) {
      this.seed(sessionKey, items, state);
      return { detail: null, status: null };
    }

    const phase = state?.phase ?? "idle";
    const dialogKey = state?.dialog?.id ?? state?.dialog?.method ?? null;
    let statusMsg = null;
    if (dialogKey !== this.lastDialog && state?.dialog) {
      statusMsg = statusSentence(phase, state.dialog);
    } else if (phase !== this.lastPhase) {
      if (phase === "working" || phase === "compacting") statusMsg = statusSentence(phase, null);
      else if (this.lastPhase === "working" && phase === "idle") statusMsg = "Response finished";
      else if (phase === "error") statusMsg = "Turn failed";
    }
    const queued = (state?.queue?.steering?.length ?? 0) + (state?.queue?.followUp?.length ?? 0);
    if (queued > this.queueSize) statusMsg = [statusMsg, "Queued " + queued + " of " + queued + ". Not sent."].filter(Boolean).join(" ");
    const order = [...(state?.queue?.steeringIds ?? []), ...(state?.queue?.followUpIds ?? [])];
    if (queued === this.queueSize && order.length === queued && order.every(id => id && this.order?.includes(id))) {
      const moved = order.findIndex((id, i) => id !== this.order[i]);
      if (moved >= 0) statusMsg = [statusMsg, "Queue reordered. Item " + (this.order.indexOf(order[moved]) + 1) +
        " is now " + (moved + 1) + " of " + queued + ". Not sent."].filter(Boolean).join(" ");
    }
    this.order = order;
    this.queueSize = queued;
    this.lastPhase = phase;
    this.lastDialog = dialogKey;

    // Newly completed assistant responses.
    const newMessages = [];
    for (const it of items ?? []) {
      if (it.kind !== "assistant" || it.parent || it.streaming) continue;
      if (this.seenAssistants.has(it.id)) continue;
      const body = plainPreview(it.text);
      if (!body) continue;
      this.seenAssistants.add(it.id);
      newMessages.push(`${speaker} said: ${body}`);
    }

    let detailOut = null;
    let statusOut = null;
    if (newMessages.length > 0) {
      // Combine message + status into one write so screen readers don't reorder two regions.
      const combined = asOneAnnouncement(statusMsg ? [...newMessages, statusMsg] : newMessages);
      this.waiting = null;
      this.waitGen++;
      this.emit("detail", combined, holdAfter(combined));
      detailOut = combined;
    } else if (statusMsg) {
      this.emit("status", statusMsg, ACTIVITY_GAP_MS);
      statusOut = statusMsg;
    }

    // Activity step announcements: spaced by 2s and held during message speech.
    const step = activityLabel && (phase === "working" || phase === "compacting") ? String(activityLabel).trim() : null;
    if (!step) {
      this.lastActivity = null;
      this.waiting = null;
      this.waitGen++;
      return { detail: detailOut, status: statusOut };
    }
    if (step !== this.lastActivity) {
      this.lastActivity = step;
      const wait = this.quietUntil - this.now();
      if (wait <= 0) {
        this.waiting = null;
        this.waitGen++;
        this.emit("detail", step, ACTIVITY_GAP_MS);
        detailOut = step;
      } else {
        const gen = ++this.waitGen;
        this.waiting = { label: step, gen };
        this.schedule?.(wait, () => {
          if (this.waitGen !== gen || this.waiting?.gen !== gen) return;
          const label = this.waiting.label;
          this.waiting = null;
          this.emit("detail", label, ACTIVITY_GAP_MS);
        });
      }
    }
    return { detail: detailOut, status: statusOut };
  }

  dump() {
    return {
      detail: this.detailText,
      status: this.statusText,
      waiting: this.waiting?.label ?? null,
      history: this.history.slice(-10),
    };
  }
}
