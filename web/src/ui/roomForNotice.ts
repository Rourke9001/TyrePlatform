const BODY_KEEPS_PX = 96;

export function makeRoomForNotice(notice: HTMLElement): void {
  const question = notice.closest<HTMLElement>(".tr-dialog");
  if (question === null) return;
  const body = question.querySelector<HTMLElement>(".tr-dialog__body");
  delete question.dataset.notice;
  question.style.marginTop = question.style.maxHeight = "";
  if (body !== null) body.style.maxHeight = "";
  const needs = notice.offsetHeight + parseFloat(getComputedStyle(question).rowGap);
  notice.style.display = "none";
  const beneath = parseFloat(getComputedStyle(question).marginTop);
  const tall = body?.offsetHeight ?? 0;
  notice.style.display = "";
  question.style.marginTop = `${beneath}px`;
  question.style.maxHeight = `calc(100% - ${beneath}px)`;
  if (needs > beneath) {
    question.dataset.notice = "above";
    if (body === null) return;
    body.style.maxHeight = `${Math.max(tall - needs, BODY_KEEPS_PX)}px`;
    const field = document.activeElement;
    if (field !== null && body.contains(field)) field.scrollIntoView({ block: "nearest" });
  }
}
