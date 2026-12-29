export async function readAnew(file: string): Promise<void> {
  const answer = await fetch(file, { cache: "reload" });
  if (answer.status >= 500) throw new Error(`${file} answered ${answer.status}`);
  await answer.arrayBuffer();
}
