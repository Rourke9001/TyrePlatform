export async function appStyles(page: Document = document): Promise<void> {
  const early = page.querySelectorAll<HTMLLinkElement>('link[rel="preload"][as="style"]');
  await Promise.all(
    Array.from(early, (link) => {
      const sheet = link.cloneNode() as HTMLLinkElement;
      sheet.rel = "stylesheet";
      return new Promise((resolve) => {
        sheet.addEventListener("load", resolve);
        link.after(sheet);
      });
    }),
  );
}
