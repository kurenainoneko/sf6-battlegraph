import {
  COLLECTOR_MESSAGE_TYPE,
  createCollectorAuthenticationRequiredMessage,
  createCollectorErrorMessage,
  createCollectorResultMessage,
  createCollectorStartedMessage,
  readBattlegraphTargetOrigin,
  readKnownReplayIds,
  readRankingState,
} from "./bridge";
import { collectBattleLogs } from "./collectBattleLogs";
import { collectOpponentPeaks } from "./collectOpponentPeaks";
import { collectRankingProfiles } from "./collectRankingProfiles";
import { collectHistory, historyParam } from "./mrHistory";

interface NextData {
  buildId?: string;
  locale?: string;
  query?: { sid?: string };
  props?: { pageProps?: { sid?: number } };
}

function readNextData(): NextData {
  const element = document.getElementById("__NEXT_DATA__");
  if (!element?.textContent) {
    throw new Error("Buckler __NEXT_DATA__ was not found");
  }
  return JSON.parse(element.textContent) as NextData;
}

function resolveUserCode(nextData: NextData): number {
  const fromProps = nextData.props?.pageProps?.sid;
  const fromQuery = Number(nextData.query?.sid);
  const fromPath = Number(window.location.pathname.match(/\/profile\/(\d+)/)?.[1]);
  const userCode = fromProps ?? (fromQuery || fromPath);
  if (!Number.isSafeInteger(userCode) || userCode <= 0) {
    throw new Error("Could not determine the profile user code");
  }
  return userCode;
}

function sendToBattlegraph(bundle: Awaited<ReturnType<typeof collectBattleLogs>>) {
  const targetOrigin = readBattlegraphTargetOrigin(window.location.hash);
  if (!targetOrigin) throw new Error("Battlegraph target origin was not found");
  const message = createCollectorResultMessage(bundle);
  if (window.opener && !window.opener.closed) window.opener.postMessage(message, targetOrigin);
  window.postMessage(message, window.location.origin);
}

async function run() {
  if (window.location.hostname !== "www.streetfighter.com") {
    throw new Error("Run this collector on www.streetfighter.com");
  }
  if (!readBattlegraphTargetOrigin(window.location.hash)) return;
  window.postMessage(createCollectorStartedMessage(), window.location.origin);
  const nextData = readNextData();
  if (!nextData.buildId) throw new Error("Buckler buildId was not found");
  const userCode = resolveUserCode(nextData);
  const locale = nextData.locale ?? "ja-jp";

  const history = new URLSearchParams(window.location.hash.slice(1)).get(historyParam);
  if (history !== null) {
    const result = await collectHistory(
      JSON.parse(history),
      userCode,
      locale,
      window.fetch.bind(window),
    );
    window.postMessage(
      { type: COLLECTOR_MESSAGE_TYPE, version: 1, history: result },
      window.location.origin,
    );
    return;
  }
  console.info("[SF6 Battlegraph] Collection started", { userCode, locale });
  const bundle = await collectBattleLogs({
    buildId: nextData.buildId,
    locale,
    userCode,
    knownReplayIds: readKnownReplayIds(window.location.hash),
    onProgress: ({ sourceType, page, totalPages }) => {
      console.info(
        `[SF6 Battlegraph] ${sourceType}: page ${page}${totalPages ? `/${totalPages}` : ""}`,
      );
    },
  });
  try {
    bundle.opponentPeaks = await collectOpponentPeaks(
      bundle,
      window.fetch.bind(window),
      window.location.origin,
      locale,
    );
  } catch (error) {
    console.warn("[SF6 Battlegraph] Opponent peak collection failed", error);
  }
  try {
    bundle.rankingSnapshot = await collectRankingProfiles(
      bundle,
      window.fetch.bind(window),
      window.location.origin,
      locale,
      {
        previous: readRankingState(window.location.hash),
        knownReplayIds: readKnownReplayIds(window.location.hash),
      },
    );
  } catch (error) {
    console.warn("[SF6 Battlegraph] Ranking collection failed", error);
  }
  sendToBattlegraph(bundle);
  console.info("[SF6 Battlegraph] Collection complete", {
    pages: bundle.pages.length,
  });
}

void run().catch((error: unknown) => {
  console.error("[SF6 Battlegraph] Collection failed", error);
  if (error instanceof Error && error.message.includes("__NEXT_DATA__")) {
    window.postMessage(createCollectorAuthenticationRequiredMessage(), window.location.origin);
    return;
  }
  window.postMessage(
    createCollectorErrorMessage(error instanceof Error ? error.message : String(error)),
    window.location.origin,
  );
});
