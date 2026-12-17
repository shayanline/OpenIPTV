import { afterEach, expect, test } from "vitest";
import { verticalFormTargets } from "../src/services/formNavigation";

afterEach(() => {
  document.body.replaceChildren();
});

function field(id: string, left: number, top: number) {
  const input = document.createElement("input");
  input.id = id;
  input.getBoundingClientRect = () => new DOMRect(left, top, 100, 50);
  return input;
}

test.each([false, true])(
  "vertical form navigation skips the companion column when RTL is %s",
  (rtl) => {
    const server = field("server", 0, 0);
    const username = field("username", rtl ? 120 : 0, 100);
    const password = field("password", rtl ? 0 : 120, 100);
    const output = field("output", 0, 200);
    const pair = document.createElement("div");
    pair.className = "form-field-pair";
    pair.append(username, password);
    document.body.append(server, pair, output);
    const controls = [server, username, password, output];
    expect(verticalFormTargets(controls, username).map((input) => input.id)).toEqual([
      "server",
      "username",
      "output",
    ]);
    expect(verticalFormTargets(controls, password).map((input) => input.id)).toEqual([
      "server",
      "password",
      "output",
    ]);
  },
);

test("vertically stacked credential fields remain separate navigation rows", () => {
  const username = field("username", 0, 0);
  const password = field("password", 0, 70);
  const pair = document.createElement("div");
  pair.className = "form-field-pair";
  pair.append(username, password);
  document.body.append(pair);
  expect(verticalFormTargets([username, password], username).map((input) => input.id)).toEqual([
    "username",
    "password",
  ]);
});

test("password actions share their field's vertical row without adding a credential row", () => {
  const server = field("server", 0, 0);
  const username = field("username", 0, 100);
  const password = field("password", 120, 100);
  const output = field("output", 0, 200);
  const reveal = document.createElement("button");
  reveal.id = "reveal";
  reveal.getBoundingClientRect = () => new DOMRect(225, 100, 50, 50);
  const control = document.createElement("div");
  control.dataset.textInputControl = "";
  control.append(password, reveal);
  const pair = document.createElement("div");
  pair.className = "form-field-pair";
  pair.append(username, control);
  document.body.append(server, pair, output);
  const controls = [server, username, password, reveal, output];
  expect(verticalFormTargets(controls, server).map((element) => element.id)).toEqual([
    "server",
    "username",
    "output",
  ]);
  expect(verticalFormTargets(controls, reveal).map((element) => element.id)).toEqual([
    "server",
    "reveal",
    "output",
  ]);
});
