/**
 * Piece 18: a birthday card made from a template and published as a link that plays on a phone.
 *
 * The template brings the card's two scenes and its fold; a candle goes on the cover and a line
 * of writing inside, the film is published, and the share link is opened in a phone-sized
 * browser where it has to play.
 *
 * Draft against the frozen test ids in docs/WAVE3.md; it moves into journeys/pieces when the
 * wave lands.
 */

import { check } from "../lib/harness.mjs";

/** The plane a person draws on in a scene: the first that is not a reference. */
function artPlane(scene) {
  return scene.planes.find((candidate) => candidate.kind !== "reference") ?? scene.planes[0];
}

export default {
  name: "card",
  piece: 18,
  browser: "chrome",

  async run(h) {
    await h.page.context().addInitScript(() => localStorage.setItem("pegbar.firstRunDone", "1"));
    await h.open();

    await h.openTemplate("birthday-card");
    let film = await h.film();
    check(film.scenes.length >= 2, `the card has a cover and an inside (${film.scenes.length} scenes)`);
    const frames = film.scenes.reduce((sum, scene) => sum + scene.length, 0);

    // The cover: a candle and its flame.
    let scene = film.scenes[0];
    let first = artPlane(scene).exposures.find((exposure) => exposure.drawing !== null);
    check(first, "the cover has a drawing to draw on");
    await h.gotoFrame(first.start);
    await h.press("tool-pencil");
    await h.setSlider("brush-size", 14);
    await h.page.getByTestId("colour").fill("#b3261e");
    await h.stroke(
      [
        [960, 640],
        [960, 430],
      ],
      { steps: 3 },
    );
    await h.stroke(
      [
        [930, 410],
        [960, 350],
        [990, 410],
      ],
      { steps: 3 },
    );
    await h.shot("02-cover");

    // The inside: two lines of writing.
    await h.press("scene-1");
    film = await h.film();
    scene = film.scenes[1];
    first = artPlane(scene).exposures.find((exposure) => exposure.drawing !== null);
    check(first, "the inside has a drawing to draw on");
    await h.gotoFrame(first.start);
    await h.page.getByTestId("colour").fill("#1c1b18");
    await h.stroke(
      [
        [700, 520],
        [1220, 520],
      ],
      { steps: 3 },
    );
    await h.stroke(
      [
        [760, 600],
        [1160, 600],
      ],
      { steps: 3 },
    );
    await h.shot("03-inside");

    // Publish it.
    const url = await h.publish({ format: "mp4", listed: false });
    const manage = await h.page.getByTestId("publish-manage-url").inputValue();
    check(url.startsWith("http"), `the share link is a url (${url})`);
    check(manage.includes("#manage="), "the manage link carries its key in the fragment");

    // It plays on a phone.
    const phone = await h.page.context().browser().newContext({
      viewport: { width: 380, height: 800 },
      deviceScaleFactor: 2,
    });
    const small = await phone.newPage();
    const errors = [];
    small.on("pageerror", (error) => errors.push(String(error)));
    await small.goto(url, { waitUntil: "load" });
    const played = await small.evaluate(async () => {
      const video = document.querySelector("video");
      if (!video) {
        return { video: false, overflow: document.documentElement.scrollWidth - window.innerWidth };
      }
      video.muted = true;
      await video.play();
      await new Promise((done) => setTimeout(done, 1500));
      return {
        video: true,
        time: video.currentTime,
        width: video.videoWidth,
        height: video.videoHeight,
        readyState: video.readyState,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    check(played.video, "the player page has a video element");
    check(played.time > 0.2, `the film plays (${Number(played.time).toFixed(2)} s in)`);
    check(played.width > 0, `the film has picture (${played.width} by ${played.height})`);
    check(played.overflow <= 0, `no horizontal overflow on a phone (${played.overflow} px)`);
    check(errors.length === 0, `the player page raised no errors (${errors.join("; ")})`);
    await small.screenshot({ path: `${h.outDir}/04-phone-player.png` });
    await phone.close();

    // The manage link is the only key, and it works from the page itself: the key lives in the
    // fragment, so the server never sees it until the page posts it.
    const keeper = await h.page.context().browser().newContext({ viewport: { width: 380, height: 800 } });
    const managing = await keeper.newPage();
    await managing.goto(manage, { waitUntil: "load" });
    await managing.getByTestId("manage-unpublish").click();
    // The result line exists from the start and says "Taking the film down…" while the request is
    // in flight, so wait for it to settle rather than for the element to appear.
    await managing.waitForFunction(
      () =>
        /taken down|no longer|unpublished|not right|gone/i.test(
          document.querySelector('[data-testid="manage-result"]')?.textContent ?? "",
        ),
      null,
      { timeout: 30_000 },
    );
    const outcome = (await managing.getByTestId("manage-result").textContent()) ?? "";
    check(
      /taken down|no longer|unpublished/i.test(outcome),
      `the manage page says what happened (${outcome.trim()})`,
    );
    await managing.screenshot({ path: `${h.outDir}/05-manage-page.png` });
    await keeper.close();

    await h.waitFor(async () => (await fetch(url)).status === 404, {
      timeout: 60_000,
      message: "the share link still answers after the manage page unpublished the film",
    });

    return {
      state: "good",
      notes: [
        `a ${frames}-frame card in two scenes from the template, published as ${url}`,
        `it played on a 380 px phone: ${played.width} by ${played.height}, ${Number(played.time).toFixed(2)} s in, no overflow`,
        "the manage link unpublished it from the page, and the share link answered 404",
      ],
    };
  },
};
