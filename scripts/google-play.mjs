import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageName = "googleplay.shayanline.openiptv";
const api = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}`;
const uploadApi = api.replace("/androidpublisher/", "/upload/androidpublisher/");
const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function versionCode(value) {
  const text = String(value ?? "");
  if (!/^[1-9]\d*$/.test(text) || Number(text) > 2_100_000_000) {
    throw new Error("Choose a positive Play version code no greater than 2100000000.");
  }
  return text;
}

function trackNames(env) {
  const tracks = {
    closed: env.GOOGLE_PLAY_CLOSED_TRACK || "alpha",
    open: env.GOOGLE_PLAY_OPEN_TRACK || "beta",
    production: env.GOOGLE_PLAY_PRODUCTION_TRACK || "production",
  };
  for (const name of ["closed", "open"]) {
    if (/(?:^|:)production$/i.test(tracks[name])) {
      throw new Error(`The ${name} testing track cannot point to production.`);
    }
  }
  if (!/(?:^|:)production$/.test(tracks.production)) {
    throw new Error(
      "The production track must be production or a form factor production track.",
    );
  }
  if (new Set(Object.values(tracks)).size !== 3) {
    throw new Error("Configure different closed, open and production track IDs.");
  }
  return tracks;
}

function readBundle(root) {
  const directory = path.join(root, "build/android-play");
  const metadata = JSON.parse(
    readFileSync(path.join(directory, "OpenIPTV-google-play.json"), "utf8"),
  );
  if (
    metadata.applicationId !== packageName ||
    metadata.distribution !== "play" ||
    metadata.artifact !== "OpenIPTV-google-play.aab" ||
    typeof metadata.version !== "string" ||
    !/^\d+\.\d+\.\d+$/.test(metadata.version)
  ) {
    throw new Error("Expected the Google Play bundle and metadata for OpenIPTV.");
  }
  const code = versionCode(metadata.versionCode);
  const bytes = readFileSync(path.join(directory, metadata.artifact));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (metadata.sha256 !== sha256)
    throw new Error("The Play bundle checksum does not match its metadata.");
  return { code, bytes, sha256, name: metadata.version };
}

/** Upload a testing bundle or promote one existing version without rebuilding it. */
export async function publishGooglePlay(
  action,
  { env = process.env, root = defaultRoot, fetchImpl = fetch } = {},
) {
  if (!["upload", "promote"].includes(action)) {
    throw new Error("Use google-play.mjs upload or google-play.mjs promote.");
  }
  const target = env.GOOGLE_PLAY_TARGET;
  const allowed = action === "upload" ? ["closed", "open"] : ["open", "production"];
  if (!allowed.includes(target)) {
    throw new Error(`${action} requires a target of ${allowed.join(" or ")}.`);
  }
  const tracks = trackNames(env);
  const targetId = tracks[target];
  const source = env.GOOGLE_PLAY_SOURCE;
  if (action === "promote" && (!["closed", "open"].includes(source) || source === target)) {
    throw new Error("Promote from a different closed or open testing track.");
  }
  const bundle = action === "upload" ? readBundle(root) : undefined;
  const code = bundle?.code ?? versionCode(env.GOOGLE_PLAY_VERSION_CODE);
  const token = env.GOOGLE_PLAY_ACCESS_TOKEN;
  if (!token) throw new Error("A Google Play access token is required.");

  async function request(method, resource, body, media = false) {
    const response = await fetchImpl(`${media ? uploadApi : api}/${resource}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined
          ? {}
          : {
              "Content-Type": media ? "application/octet-stream" : "application/json",
            }),
      },
      body: body === undefined ? undefined : media ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(media ? 600_000 : 60_000),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      const message = String(error.error?.message || response.statusText).replaceAll(
        token,
        "[redacted]",
      );
      throw new Error(
        `Google Play ${method} ${resource} failed (${response.status}): ${message}`,
      );
    }
    return response.status === 204 ? undefined : response.json();
  }

  const edit = await request("POST", "edits", {});
  if (!edit.id) throw new Error("Google Play did not return an edit ID.");
  const editPath = `edits/${encodeURIComponent(edit.id)}`;
  let committed = false;
  try {
    const listing = await request("GET", `${editPath}/tracks`);
    const available = listing.tracks ?? [];
    function findTrack(id) {
      const track = available.find((entry) => entry.track === id);
      if (!track) {
        throw new Error(
          `Play track "${id}" does not exist. Configure its track ID. Available tracks: ${available
            .map((entry) => entry.track)
            .join(", ")}.`,
        );
      }
      return track;
    }
    const destination = findTrack(targetId);
    let release;
    if (bundle) {
      release = { name: bundle.name, versionCodes: [code], status: "completed" };
    } else {
      const origin = findTrack(tracks[source]);
      const existing = origin.releases?.find(
        (entry) =>
          ["completed", "inProgress"].includes(entry.status) &&
          entry.versionCodes?.map(String).includes(code),
      );
      if (!existing) {
        throw new Error(`Version code ${code} is not a released version on ${tracks[source]}.`);
      }
      release = {
        ...(existing.name ? { name: existing.name } : {}),
        ...(existing.releaseNotes ? { releaseNotes: existing.releaseNotes } : {}),
        ...(existing.inAppUpdatePriority === undefined
          ? {}
          : { inAppUpdatePriority: existing.inAppUpdatePriority }),
        versionCodes: [code],
        status: "completed",
      };
    }

    const destinationCodes = (destination.releases ?? []).flatMap(
      (entry) => entry.versionCodes ?? [],
    );
    if (destinationCodes.some((value) => Number(value) > Number(code))) {
      throw new Error(`Track ${targetId} already contains a newer version than ${code}.`);
    }
    if (bundle) {
      const { bundles = [] } = await request("GET", `${editPath}/bundles`);
      const existing = bundles.find((entry) => String(entry.versionCode) === code);
      if (existing && existing.sha256 !== bundle.sha256) {
        throw new Error(
          `Version code ${code} already exists with a different bundle checksum.`,
        );
      }
      if (!existing) {
        const uploaded = await request(
          "POST",
          `${editPath}/bundles?uploadType=media`,
          bundle.bytes,
          true,
        );
        if (String(uploaded.versionCode) !== code || uploaded.sha256 !== bundle.sha256) {
          throw new Error("The uploaded bundle does not match its version code and checksum.");
        }
      }
    }

    const unchanged = destination.releases?.some(
      (entry) => entry.status === "completed" && entry.versionCodes?.map(String).includes(code),
    );
    if (unchanged) return { versionCode: code, track: targetId, unchanged: true };

    await request("PUT", `${editPath}/tracks/${encodeURIComponent(targetId)}`, {
      track: targetId,
      releases: [release],
    });
    // Preserve an existing review instead of silently cancelling and replacing it.
    await request(
      "POST",
      `${editPath}:commit?changesNotSentForReview=false&changesInReviewBehavior=ERROR_IF_IN_REVIEW`,
    );
    committed = true;
    return { versionCode: code, track: targetId, unchanged: false };
  } finally {
    if (!committed) await request("DELETE", editPath).catch(() => {});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  publishGooglePlay(process.argv[2])
    .then((result) => {
      console.log(
        result.unchanged
          ? `Version code ${result.versionCode} is already assigned to ${result.track}.`
          : `Submitted version code ${result.versionCode} to ${result.track}. Play review and publishing settings still apply.`,
      );
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
