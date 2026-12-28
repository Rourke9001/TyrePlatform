import { render } from "@testing-library/react";
import { expect, it } from "vitest";

import { AndList } from "./AndList";

it.each([
  [[], ""],
  [["SBX-T01"], "SBX-T01"],
  [["SBX-T01", "SBX-T02"], "SBX-T01 and SBX-T02"],
  [["SBX-T01", "SBX-T02", "SBX-T03"], "SBX-T01, SBX-T02 and SBX-T03"],
])("reads %j as a person would say it", (words, said) => {
  const { container } = render(
    <AndList>
      {words.map((word) => (
        <b key={word}>{word}</b>
      ))}
    </AndList>,
  );
  expect(container.textContent).toBe(said);
  expect([...container.querySelectorAll("b")].map((b) => b.textContent)).toEqual(words);
});
