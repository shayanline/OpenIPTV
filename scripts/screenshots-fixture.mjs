const playlistId = "readme-provider";
const films = [
  "Tideglass",
  "The Quiet Meridian",
  "Signal from Orion",
  "Northern Current",
  "Orchard at Dawn",
  "The Amber Station",
  "Letters to the Coast",
  "A Map of Tomorrow",
  "The Winter Observatory",
  "Where Rivers Meet",
  "The Paper Horizon",
  "A Light Beyond",
  "Saltwind Chronicle",
  "The Blue Compass",
  "A Season of Sparks",
  "The Lost Waypoint",
  "Echoes of Daybreak",
  "The Long Tide",
].map((name, index) => ({
  id: String(101 + index),
  name,
  category: index < 12 ? "adventure" : "drama",
}));
const series = [
  "The Glass Harbour",
  "Field Notes",
  "Night Observatory",
  "The Far Shore",
  "Small Worlds",
  "Paths of Water",
  "A Farther Coast",
  "The Atlas Room",
  "Harbour Almanac",
  "The Weather House",
  "Where the Swallows Go",
  "The Evening Route",
].map((name, index) => ({ id: String(201 + index), name, category: "stories" }));
const titles = [...films, ...series];
const artPath = (id) => `/readme/art/${id}.svg`;
const json = (body) => ({ status: 200, type: "application/json", body: JSON.stringify(body) });
const escapeXml = (text) =>
  text.replace(
    /[&<>"]/g,
    (value) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
      })[value],
  );

function artwork(id, backdrop) {
  const index = Math.max(
    0,
    titles.findIndex((item) => item.id === id),
  );
  const title = titles[index].name;
  const colours = [
    ["#092c37", "#e7b96c"],
    ["#243e39", "#e7d2a1"],
    ["#11263c", "#e49266"],
    ["#203d48", "#b6d5cf"],
    ["#49322c", "#e3b877"],
    ["#332d46", "#d5baa5"],
  ][index % 6];
  const width = backdrop ? 1280 : 400;
  const height = backdrop ? 720 : 600;
  const words = title.split(" ");
  const lines = [];
  for (const word of words) {
    if (!lines.length || `${lines.at(-1)} ${word}`.length > 17) lines.push(word);
    else lines[lines.length - 1] += ` ${word}`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 400 600" preserveAspectRatio="xMidYMid slice">
<defs><linearGradient id="sky" x2=".7" y2="1"><stop stop-color="${colours[0]}"/><stop offset="1" stop-color="#101a20"/></linearGradient>
<linearGradient id="land" x2="0" y2="1"><stop stop-color="${colours[1]}" stop-opacity=".65"/><stop offset="1" stop-color="${colours[0]}"/></linearGradient></defs>
<path fill="url(#sky)" d="M0 0h400v600H0z"/>
<circle cx="${180 + (index % 3) * 35}" cy="220" r="98" fill="${colours[1]}" opacity=".85"/>
<circle cx="110" cy="165" r="150" fill="none" stroke="${colours[1]}" opacity=".18"/>
<path d="M0 360L90 ${260 + (index % 4) * 20}l96 108 75-66 139 90v208H0z" fill="url(#land)"/>
<path d="M0 450l145-120 120 120 135-75v225H0z" fill="#0c1920" opacity=".8"/>
<path d="M210 600l-20-155 12-50 9 50 40 155" fill="${colours[1]}" opacity=".55"/>
<text x="28" y="48" fill="${colours[1]}" font-family="sans-serif" font-size="11" letter-spacing="3">OPENIPTV DEMO</text>
<text x="28" y="${510 - (lines.length - 1) * 37}" fill="#fff5df" font-family="Georgia,serif" font-size="34">${lines.map((line, i) => `<tspan x="28" dy="${i ? 37 : 0}">${escapeXml(line)}</tspan>`).join("")}</text>
<text x="28" y="568" fill="${colours[1]}" font-family="sans-serif" font-size="10" letter-spacing="2">FICTIONAL ${index < films.length ? "FILM" : "SERIES"}</text></svg>`;
}

export function screenshotResponse(requestUrl) {
  const url = new URL(requestUrl);
  const image = /^\/readme\/art\/(\d+)(-backdrop)?\.svg$/.exec(url.pathname);
  if (image) {
    return { status: 200, type: "image/svg+xml", body: artwork(image[1], !!image[2]) };
  }
  if (url.pathname !== "/readme/player_api.php") return null;
  const imageUrl = (id) => `${url.origin}${artPath(id)}`;
  const action = url.searchParams.get("action");
  if (!action) return json({ user_info: { auth: 1, status: "Active" }, server_info: {} });
  if (action === "get_live_categories") {
    return json([{ category_id: "news", category_name: "News" }]);
  }
  if (action === "get_live_streams") {
    return json([{ stream_id: 1, num: 1, name: "Example News", category_id: "news" }]);
  }
  if (action === "get_vod_categories") {
    return json([
      { category_id: "adventure", category_name: "Adventure" },
      { category_id: "drama", category_name: "Drama" },
    ]);
  }
  if (action === "get_series_categories") {
    return json([{ category_id: "stories", category_name: "Stories" }]);
  }
  if (action === "get_vod_streams" || action === "get_series") {
    const movie = action === "get_vod_streams";
    const category = url.searchParams.get("category_id");
    return json(
      (movie ? films : series)
        .filter((item) => !category || item.category === category)
        .map((item, index) => ({
          [movie ? "stream_id" : "series_id"]: item.id,
          name: item.name,
          category_id: item.category,
          [movie ? "stream_icon" : "cover"]: imageUrl(item.id),
          container_extension: "mp4",
          year: "2026",
          releaseDate: "2026-01-01",
          rating: String(7 + (index % 10) / 10),
        })),
    );
  }
  if (action === "get_vod_info" || action === "get_series_info") {
    const movie = action === "get_vod_info";
    const item =
      (movie ? films : series).find(
        (entry) => entry.id === url.searchParams.get(movie ? "vod_id" : "series_id"),
      ) ?? (movie ? films[0] : series[0]);
    const info = {
      name: item.name,
      category_id: item.category,
      movie_image: imageUrl(item.id),
      cover: imageUrl(item.id),
      backdrop_path: [`${url.origin}/readme/art/${item.id}-backdrop.svg`],
      plot: movie
        ? "A cartographer follows a trail of handwritten maps to a coastal town, where an unexpected friendship changes the journey. This is a fictional film created for the OpenIPTV demonstration."
        : "Two friends explore the stories behind a changing harbour, one discovery at a time. This is a fictional series created for the OpenIPTV demonstration.",
      cast: "Rowan Vale, Elin Shore",
      director: "Alex Reed",
      genre: movie ? "Adventure, Drama" : "Drama",
      rating: "8.0",
      releasedate: "2026-01-01",
      duration_secs: 6000,
    };
    if (movie) {
      return json({
        info,
        movie_data: {
          stream_id: item.id,
          category_id: item.category,
          container_extension: "mp4",
        },
      });
    }
    return json({
      info,
      episodes: Object.fromEntries(
        [1, 2].map((season) => [
          String(season),
          ["New Coordinates", "The Crossing", "A Familiar Place", "The Harbour Lights"].map(
            (title, index) => ({
              id: `${item.id}${season}${index + 1}`,
              episode_num: index + 1,
              title,
              container_extension: "mp4",
              season,
              info: {
                movie_image: imageUrl(item.id),
                plot: "A new arrival brings an unexpected story to the harbour. Fictional demonstration episode.",
                duration_secs: 2700,
              },
            }),
          ),
        ]),
      ),
    });
  }
  return json([]);
}

export function screenshotSeed(port) {
  const origin = `http://127.0.0.1:${port}`;
  const settings = {
    playlists: [
      {
        id: playlistId,
        name: "Demo collection",
        source: {
          kind: "xtream",
          server: `${origin}/readme`,
          username: "demo",
          password: "fictional-demo",
          output: "m3u8",
        },
        sourceVersion: 1,
      },
    ],
    activePlaylistId: playlistId,
    resumeLast: false,
    panelTimeout: 0,
    showClock: true,
    aspectId: "auto",
    locale: "en",
  };
  const personal = {
    favourites: [],
    lastPlayed: null,
    progress: films.slice(0, 3).map((item, index) => ({
      itemKey: `xtream:${playlistId}:movie:${item.id}`,
      playlistId,
      kind: "movie",
      providerId: item.id,
      categoryKey: `movie:${item.category}`,
      extension: "mp4",
      seconds: [1920, 840, 3060][index],
      duration: 6000,
      updatedAt: 1790935200000 - index * 1000,
      name: item.name,
      logo: `${origin}${artPath(item.id)}`,
    })),
  };
  return `(() => {
    localStorage.setItem("openiptv.settings", ${JSON.stringify(JSON.stringify(settings))});
    localStorage.setItem("openiptv.personal", ${JSON.stringify(JSON.stringify(personal))});
    localStorage.removeItem("openiptv.last");
    localStorage.removeItem("app:last-mode:${playlistId}");
    return true;
  })()`;
}
