import { gzipSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { CACHE_BUDGET_BYTES } from "../src/services/disk";
import {
  type BuiltGuide,
  GuideBuilder,
  guideBucket,
  PACKED_BYTES,
  rowsFrom,
} from "../src/services/guideBuilder";
import {
  fit,
  type ProgrammeRow,
  textBytes,
  tidyRows,
  type WantedChannel,
  XmltvReader,
  xmltvTime,
} from "../src/services/xmltv";

const NOW = Date.UTC(2026, 11, 25, 12) / 1000;
const want = (id: string, names: string[] = [], archiveDays = 3): WantedChannel => ({
  key: id || names[0],
  id,
  names,
  archiveDays,
  shiftSeconds: [0, 0],
});
const GUIDE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE tv SYSTEM "xmltv.dtd">
<tv generator-info-name="x">
  <channel id="One"><display-name lang="en">The One</display-name></channel>
  <channel id='two.tv'><display-name>Second_Channel</display-name><icon src="i.png"/></channel>
  <channel id="other"><display-name>Other</display-name></channel>
  <programme start="20261225100000 +0000" stop="20261225110000 +0000" channel="One"><title lang="en">News &amp; <![CDATA[ignored]]></title></programme>
  <programme start="20261225130000 +0300" stop="20261225140000 +0300" channel="One"><title>Same time</title><desc>Again</desc></programme>
  <programme start="20261224090000" channel="One" stop="20261224100000"><title>Rock &#38; Roll &lt;live&gt;</title><desc>  Two
    lines  </desc></programme>
  <programme start="20261201090000 +0000" stop="20261201100000 +0000" channel="One"><title>Too old</title></programme>
  <programme start="20261225120000 +0000" channel="two.tv"><title>Open end</title></programme>
  <programme start="20261225123000 +0000" channel="two.tv"><title>Last</title></programme>
  <programme start="20261225123000 +0000" channel="other"><title>Unwanted</title></programme>
</tv>`;

/** The reader with somewhere to put things, answering for the channels that were matched. */
function readerFor(wanted: WantedChannel[]) {
  const pieces = new Map<string, ProgrammeRow[]>();
  const reader = new XmltvReader(wanted, NOW, (id, rows) => {
    pieces.set(id, [...(pieces.get(id) ?? []), ...rows]);
  });
  return {
    push: (text: string) => reader.push(text),
    nextFile: () => reader.nextFile(),
    finish() {
      const matches = reader.finish();
      const programmes = new Map<string, ProgrammeRow[]>();
      for (const id of Object.values(matches)) {
        const rows = pieces.get(id);
        if (rows) programmes.set(id, tidyRows(rows));
      }
      return { matches, programmes };
    },
  };
}

const read = (text: string, wanted: WantedChannel[], size = text.length) => {
  const reader = readerFor(wanted);
  for (let i = 0; i < text.length; i += size) reader.push(text.slice(i, i + size));
  return reader.finish();
};

test.each([
  ["20261225013000 +0300", Date.UTC(2026, 11, 24, 22, 30)],
  ["20261225013000 -0330", Date.UTC(2026, 11, 25, 5, 0)],
  ["20261225013000", Date.UTC(2026, 11, 25, 1, 30)],
  ["202612250130 Z", Date.UTC(2026, 11, 25, 1, 30)],
])("time %s", (value, expected) => expect(xmltvTime(value)).toBe(expected / 1000));
test("a time that is not one", () => expect(xmltvTime("tomorrow")).toBeNull());

test("a channel over its share loses what is furthest from now, and never what is on", () => {
  const row = (hours: number): ProgrammeRow => [
    NOW + hours * 3600,
    NOW + hours * 3600 + 3600,
    "Title",
    "About it",
  ];
  const day = Array.from({ length: 48 }, (_, i) => row(i - 4));
  const kept = (rows: number, title = 1) => {
    const share = textBytes([row(0)]) * rows * title;
    return tidyRows(
      fit(
        day.map((each) => [...each]),
        share,
        [NOW, NOW],
      ),
    ).map((each) => [(each[0] - NOW) / 3600, !!each[3]]);
  };
  expect(kept(60)).toHaveLength(48);
  expect(kept(40)).toHaveLength(48);
  expect(kept(40).filter(([, about]) => about).length).toBeLessThan(48);
  const few = kept(3);
  expect(few.map(([hour]) => hour)).toContain(0);
  expect(few.length).toBeLessThan(12);

  // One that began long ago is still nearer than any that has yet to begin.
  const long: ProgrammeRow = [NOW - 9 * 3600, NOW + 3600, "Title", "About it"];
  const after = day.filter((each) => each[0] >= NOW + 3600);
  const three = textBytes([long]) * 3;
  expect(tidyRows(fit([long, ...after], three, [NOW, NOW]))[0]).toEqual(long);

  // Where the playlist takes twenty hours off, what the file has in twenty hours is on now.
  const shifted = tidyRows(
    fit(
      day.map((each) => [...each]),
      three,
      [NOW + 20 * 3600, NOW + 20 * 3600],
    ),
  );
  expect(shifted.map((each) => (each[0] - NOW) / 3600)).toContain(20);
});

describe("reading a guide", () => {
  const wanted = [want("ONE"), want("", ["second channel"], 0)];

  test("keeps what the playlist can use, matched by id or by name", () => {
    const { matches, programmes } = read(GUIDE, wanted);
    expect(matches).toEqual({ ONE: "one", "second channel": "two.tv" });
    expect([...programmes.keys()].sort()).toEqual(["one", "two.tv"]);
    expect(programmes.get("one")?.map((row) => [row[2], row[3]])).toEqual([
      ["Rock & Roll <live>", "Two lines"],
      ["News & ignored", ""],
    ]);
    // An open ended programme runs to the next one, and the last for an hour.
    expect(programmes.get("two.tv")?.map((row) => row[1] - row[0])).toEqual([1800, 3600]);
  });

  test.each([1, 2, 7, 13, 64, 501])("arrives the same in pieces of %i", (size) => {
    expect(read(GUIDE, wanted, size)).toEqual(read(GUIDE, wanted));
  });

  test("an id beats a name, whichever comes first in the file", () => {
    const text = `<tv><channel id="b"><display-name>One</display-name></channel><channel id="a"><display-name>Else</display-name></channel><programme start="20261225120000 +0000" channel="a"><title>T</title></programme><programme start="20261225120000 +0000" channel="b"><title>T</title></programme></tv>`;
    expect(read(text, [want("a", ["one"])]).matches).toEqual({ a: "a" });
    expect(read(text, [want("gone", ["one"])]).matches).toEqual({ gone: "b" });
  });

  test("an id in a later file beats a name in an earlier one", () => {
    const show = (id: string, title: string) =>
      `<programme start="20261225120000 +0000" channel="${id}"><title>${title}</title></programme>`;
    const reader = readerFor([want("discovery.de", ["Discovery"])]);
    reader.push(
      `<tv><channel id="us"><display-name>Discovery</display-name></channel>${show("us", "US")}</tv>`,
    );
    reader.nextFile();
    reader.push(`<tv><channel id="discovery.de"/>${show("discovery.de", "DE")}</tv>`);
    const { matches, programmes } = reader.finish();
    expect(matches).toEqual({ "discovery.de": "discovery.de" });
    expect([...programmes.keys()]).toEqual(["discovery.de"]);
  });

  test("among names, the guide name comes first and an entry without programmes last", () => {
    const channel = (id: string, name: string) =>
      `<channel id="${id}"><display-name>${name}</display-name></channel>`;
    const show = (id: string) =>
      `<programme start="20261225120000 +0000" channel="${id}"><title>T</title></programme>`;
    const matches = (text: string, names: string[]) =>
      read(`<tv>${text}</tv>`, [want("", names)]).matches;
    expect(
      matches(
        channel("us", "Discovery") + channel("de", "Discovery DE") + show("us") + show("de"),
        ["Discovery DE", "Discovery"],
      ),
    ).toEqual({ "Discovery DE": "de" });
    expect(
      matches(channel("old", "ARD") + channel("ard.de", "ARD") + show("ard.de"), ["ARD"]),
    ).toEqual({ ARD: "ard.de" });
  });

  test.each([1, 7, 1000])("what is commented out is not there, in pieces of %i", (size) => {
    const { programmes } = read(
      `<tv><!-- <channel id="one"><display-name>x</display-name></channel> </tv>
      <programme start="20261225120000 +0000" stop="20261225130000 +0000" channel="one"><title>Old</title></programme> -->
      <programme start="20261225120000 +0000" stop="20261225130000 +0000" channel="one"><title>New</title></programme>`,
      [want("one")],
      size,
    );
    expect(programmes.get("one")?.map((row) => row[2])).toEqual(["New"]);
  });

  test("a long programme without an end is on until the next one starts", () => {
    const { programmes } = read(
      `<tv><programme start="20261225060000 +0000" channel="one"><title>Long</title></programme><programme start="20261225140000 +0000" channel="one"><title>Next</title></programme></tv>`,
      [want("one", [], 0)],
    );
    expect(programmes.get("one")?.map((row) => [row[2], row[1] > NOW])).toEqual([
      ["Long", true],
      ["Next", true],
    ]);
  });

  test("a shifted channel keeps what is on once the shift is applied", () => {
    const shifted = {
      ...want("one", [], 0),
      shiftSeconds: [8 * 3600, 8 * 3600] as [number, number],
    };
    const text = `<tv><programme start="20261225040000" stop="20261225050000" channel="one"><title>Now</title></programme></tv>`;
    expect(read(text, [shifted]).programmes.get("one")).toHaveLength(1);
    expect(read(text, [want("one", [], 0)]).programmes.size).toBe(0);
  });

  test("a file that jumps between channels gives each of them its programmes", () => {
    const at = (hour: number) => String(hour).padStart(2, "0");
    let text = "<tv>";
    for (let hour = 0; hour < 24; hour++) {
      for (const id of ["a", "b", "c"]) {
        text += `<programme start="20261225${at(hour)}0000" channel="${id}"><title>${id}${hour}</title></programme>`;
      }
    }
    const { programmes } = read(text, [want("a"), want("b"), want("c")]);
    for (const id of ["a", "b", "c"]) {
      expect(programmes.get(id)?.map((row) => row[2])).toEqual(
        Array.from({ length: 24 }, (_, hour) => `${id}${hour}`),
      );
    }
  });

  test("an id two files use for different channels does not mix them up", () => {
    const file = (name: string, title: string) =>
      `<tv><channel id="1"><display-name>${name}</display-name></channel><programme start="20261225120000 +0000" channel="1"><title>${title}</title></programme></tv>`;
    const reader = readerFor([want("", ["First"]), want("", ["World"])]);
    reader.push(file("First", "First news"));
    reader.nextFile();
    reader.push(file("World", "World news"));
    expect(reader.finish().matches).toEqual({ First: "1" });

    // Also where the first file only lists the channel.
    const other = readerFor([want("", ["First"]), want("", ["World"])]);
    other.push('<tv><channel id="1"><display-name>First</display-name></channel></tv>');
    other.nextFile();
    other.push(file("World", "World news"));
    expect(other.finish().matches).toEqual({ World: "1" });
  });

  test("a damaged or hostile guide costs little", () => {
    const programme = (title: string) =>
      `<tv><programme start="20261225120000 +0000" channel="one"><title>${title}</title></programme></tv>`;
    const started = performance.now();
    for (const text of ["&", "<", "<title", "<title ", "<title>", "<desc ", "<desc>"]) {
      read(programme(text.repeat(2500)).repeat(200), [want("one")]);
    }
    for (const text of ["<display-name ", "<display-name>"]) {
      read(`<channel id="one">${text.repeat(1200)}</channel>`.repeat(200), [want("one")]);
    }
    expect(performance.now() - started).toBeLessThan(3000);
    const reader = readerFor([want("one")]);
    expect(() => {
      for (let i = 0; i < 40; i++) reader.push(`<programme x="${"a".repeat(65_536)}`);
    }).toThrow("damaged");
    expect(
      read(programme("A &constructor; B"), [want("one")]).programmes.get("one")?.[0][2],
    ).toBe("A &constructor; B");
  });

  test("a second file fills gaps and changes nothing it finds covered", () => {
    const reader = readerFor([want("one"), want("two.tv")]);
    reader.push(GUIDE.replace(/<programme[^>]*channel="two.tv"[\s\S]*?<\/programme>/g, ""));
    reader.nextFile();
    reader.push(GUIDE.replace(/<title/g, "<title x='1'").replace("Rock", "Changed"));
    const { programmes } = reader.finish();
    expect(programmes.get("one")?.[0][2]).toContain("Rock");
    expect(programmes.get("two.tv")).toHaveLength(2);
  });
});

describe("guide files as they are served", () => {
  const build = (bytes: Uint8Array, wanted: WantedChannel[], size = bytes.length) => {
    const builder = new GuideBuilder(wanted, NOW);
    for (let i = 0; i < bytes.length; i += size) builder.push(bytes.slice(i, i + size));
    builder.endFile();
    return builder.finish();
  };
  const rows = (guide: BuiltGuide, id: string) => rowsFrom(guide.buckets[guideBucket(id)], id);
  const titles = (guide: BuiltGuide, id: string) => rows(guide, id).map((row) => row[2]);

  test("a provider's whole guide fits, with every day of every recording", () => {
    // Shaped like a real one: 2,000 channels, half of them recorded for five days.
    const wanted = Array.from({ length: 2000 }, (_, i) => want(`c${i}`, [], i % 2 ? 5 : 0));
    const builder = new GuideBuilder(wanted, NOW);
    const encoder = new TextEncoder();
    const words =
      "новости фильм сериал погода спорт детский музыка вечер история город мир дом".split(" ");
    let seed = 7;
    const say = (count: number) => {
      let text = "";
      for (let i = 0; i < count; i++) {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        text += `${words[seed % words.length]}${seed % 97} `;
      }
      return text;
    };
    builder.push(
      encoder.encode(`<tv>${wanted.map(({ id }) => `<channel id="${id}"/>`).join("")}`),
    );
    for (let c = 0; c < wanted.length; c++) {
      let text = "";
      for (let p = 0; p < 210; p++) {
        const start = NOW + (p - 150) * 2880;
        text += `<programme start="${stamp(start)}" stop="${stamp(start + 2880)}" channel="c${c}"><title>${say(3)}${p}</title><desc>${say(20)}</desc></programme>`;
      }
      builder.push(encoder.encode(text));
    }
    builder.endFile();
    const guide = builder.finish();
    const bytes = guide.buckets.reduce((sum, bucket) => sum + bucket.length, 0);
    expect(bytes).toBeLessThan(22 * 1024 * 1024);
    for (let c = 0; c < wanted.length; c++) {
      const kept = rows(guide, `c${c}`);
      const now = kept.find((row) => row[0] === NOW);
      expect([c, !!now?.[3]]).toEqual([c, true]);
      if (c % 2) expect([c, kept.length, kept[0][0]]).toEqual([c, 210, NOW - 150 * 2880]);
      else expect([c, kept.length > 60 && kept.length < 70]).toEqual([c, true]);
    }
  }, 60_000);

  /* Text that packs about as badly as prose does, which a list of the same few words does not. */
  const proseSayer = (letters: string) => {
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    let prose = "";
    while (prose.length < 2_000_000) {
      prose += letters[Math.floor((random(1000) / 1000) ** 2 * letters.length)];
      if (random(6) === 0) prose += " ";
    }
    return (count: number) => prose.substr(random(prose.length - count), count);
  };
  const stamp = (seconds: number) =>
    new Date(seconds * 1000).toISOString().replace(/[-:T]/g, "").slice(0, 14);
  /** So many channels of so many programmes, of which number `on` is on now. */
  const wordyGuide = (
    order: string,
    channels: number,
    count: number,
    on: number,
    days: number,
    id = (c: number) => `c${c}`,
  ) => {
    const say = proseSayer(
      days > 5 ? "оеаинтсрвлкмдпуяыьгзбчйхжшюцщэфъ" : "etaoinshrdlucmfwypvbgkjqxz",
    );
    const length = Math.floor((days * 86400) / on);
    const programme = (c: number, p: number) => {
      const start = NOW + (p - on) * length;
      // The first one says nothing about its programmes, and so has nothing it could give up.
      const about = c ? `<desc>${say(280)}</desc>` : "";
      return `<programme start="${stamp(start)}" stop="${stamp(start + length)}" channel="${id(c)}"><title>${say(30)}</title>${about}</programme>`;
    };
    const wanted = Array.from({ length: channels }, (_, i) => want(id(i), [], days));
    const builder = new GuideBuilder(wanted, NOW);
    const encoder = new TextEncoder();
    const [outer, inner] = order === "time" ? [count, channels] : [channels, count];
    if (order === "time") {
      // The only file to list channels lists one, which says nothing of how many there are.
      builder.push(encoder.encode(`<tv><channel id="${id(1)}"/></tv>`));
      builder.endFile();
    }
    builder.push(encoder.encode("<tv>"));
    for (let i = 0; i < outer; i++) {
      let text = "";
      for (let j = 0; j < inner; j++) {
        text += order === "time" ? programme(j, i) : programme(i, j);
      }
      builder.push(encoder.encode(text));
    }
    builder.push(encoder.encode("</tv>"));
    expect(builder.endFile()).toBe(true);
    return builder.finish();
  };
  const sizeOf = (guide: BuiltGuide) =>
    guide.buckets.reduce((sum, bucket) => sum + bucket.length, 0);

  test.each([
    ["channel", 1000, 210, 150],
    ["time", 4000, 52, 37],
  ])(
    "a wordy guide sorted by %s fits, and loses the descriptions furthest from now",
    (order, channels, count, on) => {
      // Named at length, since the names are kept as well and take their part of the room.
      const id = (c: number) => `${"a.long.name.".repeat(20)}${c}`;
      const guide = wordyGuide(order, channels, count, on, 5, id);
      const size = sizeOf(guide) + JSON.stringify(guide.matches).length;
      expect(size).toBeGreaterThan(PACKED_BYTES * 0.75);
      expect(size).toBeLessThan(PACKED_BYTES);
      expect(PACKED_BYTES).toBeLessThan(CACHE_BUDGET_BYTES.guide * 0.95);
      for (let c = 0; c < channels; c++) {
        const kept = rows(guide, id(c));
        expect([c, kept.length]).toEqual([c, count]);
        expect([c, kept[0][3], !!kept[on][3]]).toEqual([c, "", c > 0]);
      }
    },
    120_000,
  );

  test.each(["channel", "time"])(
    "a month of recordings sorted by %s does not cost what is on now",
    (order) => {
      const guide = wordyGuide(order, 40, 1200, 1120, 30);
      for (let c = 0; c < 40; c++) {
        const kept = rows(guide, `c${c}`);
        const now = kept.find((row) => row[0] === NOW);
        expect([c, !!now, !!now?.[3]]).toEqual([c, true, c > 0]);
        expect(kept[kept.length - 1][0]).toBeGreaterThan(NOW + 86400);
      }
    },
    120_000,
  );

  test("a file cut short is told from a whole one, and padding after the end is passed over", () => {
    const whole = new Uint8Array(gzipSync(GUIDE));
    const end = (bytes: Uint8Array) => {
      const builder = new GuideBuilder([want("one")], NOW);
      builder.push(bytes);
      return builder.endFile();
    };
    expect(end(whole)).toBe(true);
    expect(end(whole.slice(0, whole.length * 0.7))).toBe(false);
    expect(end(new TextEncoder().encode(GUIDE.slice(0, -40)))).toBe(false);
    expect(end(Uint8Array.from([...whole, ...new Uint8Array(512)]))).toBe(true);

    // Whole as well, and still not what anybody meant to serve, whatever came before it.
    const builder = new GuideBuilder([want("one")], NOW);
    for (const [file, good] of [
      [GUIDE, true],
      ["<tv></tv>", false],
      [GUIDE, true],
    ] as const) {
      builder.push(new TextEncoder().encode(file));
      expect(builder.endFile()).toBe(good);
    }
  });

  test("a channel may be called what every object already has", () => {
    for (const id of ["constructor", "__proto__"]) {
      const listed = `<tv><channel id="${id}"/></tv>`;
      const guide = build(new TextEncoder().encode(listed), [want(id)]);
      expect(rows(guide, id)).toEqual([]);
      const shown = listed.replace(
        "</tv>",
        `<programme start="20261225120000 +0000" channel="${id}"><title>T</title></programme></tv>`,
      );
      expect(titles(build(new TextEncoder().encode(shown), [want(id)]), id)).toEqual(["T"]);
    }
  });

  test.each([1, 5, 100, 100000])("gzip in pieces of %i", (size) => {
    const guide = build(new Uint8Array(gzipSync(GUIDE)), [want("one")], size);
    expect(titles(guide, "one")).toEqual(["Rock & Roll <live>", "News & ignored"]);
    expect(guide.seen).toBe(7);
  });

  test("letters split between pieces, and an older encoding", () => {
    const text = `<?xml version="1.0"?><tv><programme start="20261225120000 +0000" channel="one"><title>Время ü</title></programme></tv>`;
    expect(titles(build(new TextEncoder().encode(text), [want("one")], 3), "one")).toEqual([
      "Время ü",
    ]);
    const cyrillic = [0xc2, 0xf0, 0xe5, 0xec, 0xff]; // "Время" in windows-1251
    const old = text.replace('"1.0"', '"1.0" encoding="windows-1251"');
    const at = old.indexOf("Время ü");
    const bytes = Uint8Array.from([
      ...[...old.slice(0, at)].map((c) => c.charCodeAt(0)),
      ...cyrillic,
      ...[...old.slice(at + 7)].map((c) => c.charCodeAt(0)),
    ]);
    // Packed under a long name, so that little of the text is among the first bytes.
    const plain = gzipSync(bytes);
    const name = [...new TextEncoder().encode("guide".repeat(30)), 0];
    const packed = [...plain.slice(0, 3), 8, ...plain.slice(4, 10), ...name, ...plain.slice(10)];
    for (const file of [bytes, Uint8Array.from(packed)]) {
      for (const size of [file.length, 20]) {
        expect(titles(build(file, [want("one")], size), "one")).toEqual(["Время"]);
      }
    }
  });

  test("an unsupported package says so, and an error page holds nothing", () => {
    const xz = Uint8Array.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0, 0]);
    expect(() => build(xz, [want("one")])).toThrow("XZ");
    expect(build(new TextEncoder().encode("<html>no</html>"), [want("one")]).seen).toBe(0);
  });
});
