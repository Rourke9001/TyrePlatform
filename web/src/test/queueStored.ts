import { loadDraft } from "../capture/draft";
import { queueDraft, type OutboxEntry } from "../capture/outbox";
import type { SubmitMeta } from "../capture/payload";

// Queues the draft a test wrote straight to storage, where the app passes the
// one on screen.
export async function queueStored(meta: SubmitMeta): Promise<OutboxEntry> {
  const draft = await loadDraft();
  if (!draft) throw new Error("The test stored no draft.");
  return queueDraft(draft, meta);
}
