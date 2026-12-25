/**
 * Split long synchronous work into short slices so a key press is never stuck behind it.
 *
 * `due` is cheap enough to call once per item: it reads the clock only every 256 calls.
 * When it answers yes, `pause` hands the main thread back for one macrotask, and the caller
 * checks whether its owner still wants the result before continuing.
 */
export function createWorkSlicer(sliceMs = 8) {
  let started = performance.now();
  let calls = 0;
  return {
    due: () => {
      calls += 1;
      return (calls & 255) === 0 && performance.now() - started >= sliceMs;
    },
    pause: () =>
      new Promise<void>((resolve) => {
        setTimeout(() => {
          started = performance.now();
          resolve();
        }, 0);
      }),
  };
}

/**
 * The text of a cached Blob. Blob.text is newer than Chromium 69, so older televisions read
 * through a Response instead, which every supported engine has.
 */
export const blobText = (blob: Blob): Promise<string> =>
  typeof blob.text === "function" ? blob.text() : new Response(blob).text();

/** Its bytes, with the same detour for the same televisions. */
export const blobBytes = async (blob: Blob): Promise<Uint8Array> =>
  new Uint8Array(
    await (typeof blob.arrayBuffer === "function"
      ? blob.arrayBuffer()
      : new Response(blob).arrayBuffer()),
  );
