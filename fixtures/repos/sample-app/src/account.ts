// @ts-nocheck — synthetic fixture file, never executed or type-checked.
// Synthetic fixture source. Not executed by The Legislator.
export async function deleteAccount(userId: string): Promise<void> {
  await db.users.delete({ where: { id: userId } });
  await queue.publish('erasure_request', { userId });
}
declare const db: any;
declare const queue: any;
