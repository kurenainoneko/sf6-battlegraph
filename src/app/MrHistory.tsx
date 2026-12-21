import type { Firestore } from "firebase/firestore/lite";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  keyOf,
  pending,
  type Sample,
  summarize,
  supportsPeak,
  type Task,
  validId,
} from "../domain/buckler/mrHistory";
import type { NormalizedMatch } from "../domain/buckler/types";
import { extractObservedPeaks } from "../domain/storage/historyImport";
import { loadHistory, saveHistory } from "../firebase/mrHistory";
import { useI18n } from "../i18n/useI18n";
import { backfillHistory, historyDeadline, historyPlan, pageSize } from "./backfillHistory";
import { requestHistory } from "./requestHistory";

interface Props {
  db: Firestore;
  owner: number;
  current: number;
  matches: NormalizedMatch[];
  admin: boolean;
  ready: boolean;
  busy: boolean;
  setBusy: (value: boolean) => void;
}

export function MrHistory({ db, owner, current, matches, admin, ready, busy, setBusy }: Props) {
  const { locale } = useI18n();
  const ja = locale === "ja";
  const [page, setPage] = useState<number | null>(null);
  const [cache, setCache] = useState<Sample[] | null>(null);
  const [message, setMessage] = useState("");
  const [stage, setStage] = useState("");
  const [refreshCurrent, setRefreshCurrent] = useState(false);
  const [batch, setBatch] = useState<Task[]>([]);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    if (!stage) return;
    const start = Date.now();
    const timer = window.setInterval(
      () => setSeconds(Math.floor((Date.now() - start) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [stage]);
  const [running, setRunning] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const [auto, setAuto] = useState<"idle" | "active" | "stopping" | "paused">("idle");
  const [progress, setProgress] = useState("");
  useEffect(() => {
    if (!admin || !ready || !current) controller.current?.abort();
    return () => controller.current?.abort();
  }, [admin, ready, current]);
  const opponents = useMemo(() => {
    const people = new Map<number, { name: string; chars: Map<number, string> }>();
    for (const { opponent: o } of [...matches].sort((a, b) => b.playedAtEpoch - a.playedAtEpoch)) {
      const id = o.player.short_id;
      if (id === owner || !validId(id)) continue;
      const person = people.get(id) ?? {
        name: o.player.fighter_id || String(id),
        chars: new Map<number, string>(),
      };
      const char = o.playing_character_id ?? o.character_id;
      if (char != null)
        person.chars.set(char, o.playing_character_name ?? o.character_name ?? String(char));
      people.set(id, person);
    }
    return people;
  }, [owner, matches]);
  const positions = useMemo(
    () => new Map([...opponents.keys()].map((id, index) => [id, index + 1])),
    [opponents],
  );
  const ids = useMemo(
    () =>
      page === null ? [] : [...opponents.keys()].slice(page * pageSize, (page + 1) * pageSize),
    [opponents, page],
  );
  useEffect(() => {
    if (!ids.length) return;
    let active = true;
    setCache(null);
    setMessage("");
    historyDeadline(() => loadHistory(db, owner, ids))
      .then((values) => {
        if (active) setCache(values);
      })
      .catch(() => {
        if (active)
          setMessage(
            ja ? "履歴の読み込みに失敗。開き直してください。" : "Load failed. Reopen to retry.",
          );
      });
    return () => {
      active = false;
    };
  }, [db, owner, ids, ja]);
  const {
    tasks: jobs,
    missing,
    closed,
    refresh,
  } = historyPlan(ids, current, cache ?? [], refreshCurrent);
  const breakdown: [string, Task[]][] = [
    [ja ? "未取得" : "Missing", missing],
    [ja ? "終了後の再確認" : "Recheck closed Acts", closed],
    [ja ? "今期の更新候補" : "Optional refresh", refresh],
  ];
  function describe(tasks: Task[]) {
    const groups = new Map<string, string[]>();
    for (const task of tasks) {
      const key = `#${positions.get(task.opponent)} ${opponents.get(task.opponent)?.name ?? task.opponent} · ACT ${task.act}`;
      const label = task.metric === "peak" ? (ja ? "最高" : "Peak") : ja ? "直近" : "Latest";
      groups.set(key, [...(groups.get(key) ?? []), label]);
    }
    return [...groups].map(([key, metrics]) => `${key} ${metrics.join("/")}`).join("　｜　");
  }
  function fetchLabel() {
    if (running) return ja ? "補完中…" : "Fetching…";
    if (!current) return ja ? "先に通常同期してください" : "Sync battles first";
    if (!ready) return ja ? "拡張 1.1.10 が必要" : "Connector 1.1.10 required";
    if (!cache) return "…";
    if (!jobs.length) return ja ? "取得済み" : "Up to date";
    if (!missing.length && !closed.length)
      return ja ? `今期を更新（${jobs.length}件）` : `Refresh current Act (${jobs.length})`;
    return ja ? `このページを補完（${jobs.length}件）` : `Fetch page (${jobs.length})`;
  }
  async function reuse(file?: File) {
    if (!admin || busy || !file) return;
    setBusy(true);
    setRunning(true);
    try {
      const { records, skipped } = extractObservedPeaks(
        JSON.parse(await file.text()),
        owner,
        new Set(opponents.keys()),
      );
      if (
        records.length &&
        !window.confirm(
          ja
            ? `全期間の最高MR記録 ${records.length} 件をFirestoreに追加します。公開設定では履歴も公開されます。続けますか？`
            : `Import ${records.length} observed peaks into Firestore for all periods? History is public in public mode.`,
        )
      )
        return;
      await saveHistory(db, owner, records);
      setCache(await historyDeadline(() => loadHistory(db, owner, ids)));
      setMessage(
        (ja ? "照合済み " : "Processed ") +
          records.length +
          (ja ? " 件・解析不可 " : " · Skipped ") +
          skipped,
      );
    } catch (error) {
      setMessage(
        (ja ? "読込・保存失敗 " : "Import failed ") + (error instanceof Error ? error.message : ""),
      );
    } finally {
      setBusy(false);
      setRunning(false);
    }
  }
  async function run(all: boolean) {
    if (!admin || busy || !ready || !cache || !current || controller.current) return;
    const targets = all ? [...opponents.keys()] : ids;
    const count = targets.length * pending(targets.slice(0, 1), current, []).length;
    const policy = refreshCurrent
      ? ja
        ? "今期の24時間経過分も更新します。"
        : "Includes stale current Act entries."
      : ja
        ? "取得済みの今期分はスキップします。"
        : "Skips saved current Act entries.";
    const scope = all ? (ja ? "全ページ" : "All pages") : ja ? "このページ" : "This page";
    if (
      !window.confirm(
        ja
          ? `${scope}の${targets.length}人分を対象に未取得分と終了後の再確認を含め、最大8件ずつ処理します（全${count}件）。${policy}Bucklerの通信失敗時は進展がなければ最大2回再試行します。Firestoreに保存し、公開設定では履歴も公開されます。完了までこのタブを開いてください。開始しますか？`
          : `${scope} · ${policy} Fetch eligible history for ${targets.length} opponents in groups of 8 (up to ${count} entries plus two retries without progress). Save to Firestore? History is public in public mode. Keep this tab open.`,
      )
    )
      return;
    let savedCount = 0;
    let lastProgress = "";
    let phase = "";
    const control = new AbortController();
    controller.current = control;
    setAuto("active");
    setBusy(true);
    setRunning(true);
    setMessage("");
    let completed = false;
    try {
      await backfillHistory({
        opponents: targets,
        current,
        signal: control.signal,
        load: (group) => historyDeadline(() => loadHistory(db, owner, group)),
        refreshCurrent,
        request: (tasks) => {
          setBatch(tasks);
          return requestHistory(owner, current, tasks);
        },
        save: async (records) => {
          setBatch(records);
          await historyDeadline((signal) => saveHistory(db, owner, records, signal));
          savedCount += records.length;
          const visible = records.filter((r) => ids.includes(r.opponent));
          if (visible.length)
            setCache((previous) => {
              const merged = new Map(previous?.map((r) => [keyOf(r), r]));
              for (const r of visible) merged.set(keyOf(r), r);
              return [...merged.values()];
            });
        },
        stage: (step, n) => {
          if (step === "load" || step === "wait") setBatch([]);
          const labels = {
            load: ja
              ? `Firestore 読み込み中（${all ? n : (page ?? 0) + 1}ページ目）`
              : `Loading page ${all ? n : (page ?? 0) + 1} from Firestore`,
            request: ja ? `Buckler 応答待ち（${n}件）` : `Waiting for Buckler (${n})`,
            save: ja ? `Firestore 保存中（${n}件）` : `Saving ${n} to Firestore`,
            wait: ja ? `次の通信まで${n}秒待機` : `Waiting ${n}s`,
          };
          phase = labels[step];
          setStage(phase);
        },
        progress: (index, done, total, retry) => {
          const pages = `${all ? index : (page ?? 0) + 1}/${Math.ceil(opponents.size / pageSize)}`;
          lastProgress = ja
            ? `${pages}ページ・確認済み ${done}/${total}件（今回保存 ${savedCount}件）`
            : `Page ${pages} · Checked ${done}/${total} (saved this run: ${savedCount})`;
          setProgress(
            lastProgress + (retry ? (ja ? `・再試行 ${retry}/2` : ` · Retry ${retry}/2`) : ""),
          );
        },
      });
      completed = !control.signal.aborted;
      const result = completed
        ? ja
          ? `${scope}の補完が完了しました`
          : `${scope} complete`
        : ja
          ? "一時停止中。保存済みの分は再開時にスキップします。"
          : "Paused. Saved entries will be skipped on resume.";
      setMessage(`${result} ${lastProgress}`);
    } catch (error) {
      setMessage(
        `${ja ? "補完を停止しました" : "Stopped"} ${lastProgress} · ${phase} · ${error instanceof Error ? error.message : ""}`,
      );
    } finally {
      setBatch([]);
      setStage(ja ? "表示を更新中" : "Refreshing page");
      try {
        setCache(await historyDeadline(() => loadHistory(db, owner, ids)));
      } catch {
        setCache(null);
        setMessage(
          (previous) =>
            previous +
            (ja
              ? " 履歴を再読み込みできません。開き直してください。"
              : " Reload failed. Reopen to retry."),
        );
      }
      controller.current = null;
      setAuto(completed || !all ? "idle" : "paused");
      setStage("");
      setProgress("");
      setRunning(false);
      setBusy(false);
    }
  }
  if (!opponents.size) return null;
  const show = (v: number | null | undefined) =>
    v === undefined ? (ja ? "未取得" : "Missing") : v === null ? (ja ? "記録なし" : "No MR") : v;
  return (
    <section className="mr-history">
      <button
        className="auth-button"
        type="button"
        disabled={running}
        aria-expanded={page !== null}
        onClick={() => setPage(page === null ? 0 : null)}
      >
        {ja ? "対戦相手のMR履歴" : "Opponent MR history"} {page === null ? "＋" : "−"}
      </button>
      {page !== null && (
        <>
          <p>
            {ja
              ? "全期間の対戦相手を新着順に表示。最高MRはACT11以降の取得分が対象です。直近はACT終了時の確定値とは限りません。"
              : "All opponents, newest first. Peaks cover fetched Acts from Act 11 onward. Latest MR may differ from final MR."}
          </p>
          {admin && cache && current > 0 && (
            <>
              <p>
                {ja
                  ? `表示中のページ　未取得 ${missing.length}件　終了後の再確認 ${closed.length}件　今期の更新候補 ${refresh.length}件`
                  : `Visible page · Missing ${missing.length} · Recheck closed Acts ${closed.length} · Current Act refresh available ${refresh.length}`}
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={refreshCurrent}
                  disabled={busy}
                  onChange={(e) => setRefreshCurrent(e.target.checked)}
                />{" "}
                {ja
                  ? `取得から24時間経過した今期（ACT ${current}）の保存済みMRも更新する（全ページ共通）`
                  : `Also refresh saved Act ${current} entries after 24 hours (all pages)`}
              </label>
              {missing.length + closed.length + refresh.length > 0 && (
                <details>
                  <summary>
                    {ja
                      ? "対象の内訳（相手・ACT・取得項目）"
                      : "Breakdown by opponent, Act and metric"}
                  </summary>
                  {breakdown.map(([title, tasks]) =>
                    tasks.length > 0 ? (
                      <p key={title}>
                        <strong>{title}</strong>　{describe(tasks)}
                      </p>
                    ) : null,
                  )}
                </details>
              )}
            </>
          )}
          <div className="mr-controls">
            <button
              className="auth-button"
              type="button"
              aria-label={ja ? "前の5人" : "Previous page"}
              disabled={running || page === 0}
              onClick={() => setPage(page - 1)}
            >
              ←
            </button>
            <span>
              {page * pageSize + 1}–{page * pageSize + ids.length} / {opponents.size}
            </span>
            <button
              className="auth-button"
              type="button"
              aria-label={ja ? "次の5人" : "Next page"}
              disabled={running || (page + 1) * pageSize >= opponents.size}
              onClick={() => setPage(page + 1)}
            >
              →
            </button>
            {admin && (
              <button
                type="button"
                className="primary-button"
                disabled={!ready || busy || !cache || !jobs.length}
                onClick={() => void run(false)}
              >
                {fetchLabel()}
              </button>
            )}
            {admin &&
              (auto === "active" || auto === "stopping" ? (
                <button
                  type="button"
                  className="auth-button"
                  disabled={auto === "stopping"}
                  onClick={() => {
                    controller.current?.abort();
                    setAuto("stopping");
                  }}
                >
                  {auto === "stopping"
                    ? ja
                      ? "処理中の分を保存して停止します…"
                      : "Pausing after this batch…"
                    : ja
                      ? "一時停止"
                      : "Pause"}
                </button>
              ) : (
                <button
                  type="button"
                  className="auth-button"
                  disabled={!current || !ready || busy || !cache}
                  onClick={() => void run(true)}
                >
                  {auto === "paused"
                    ? ja
                      ? "全ページの補完を再開"
                      : "Resume all pages"
                    : ja
                      ? "全ページを自動補完"
                      : "Fetch all pages"}
                </button>
              ))}
          </div>
          {admin && (
            <details>
              <summary>
                {ja
                  ? "既存のJSONバックアップから最高MRを補完"
                  : "Reuse observed peaks from a JSON backup"}
              </summary>
              <p>
                {ja
                  ? "全ページが対象です。過去の通常同期で取得した時点の記録として扱い、対戦履歴は復元しません。"
                  : "All pages. Imports observations from normal syncs without restoring matches."}
              </p>
              <input
                type="file"
                accept=".json"
                disabled={busy}
                onChange={(e) => {
                  void reuse(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </details>
          )}
          <p role="status">
            {progress || message || (!cache ? (ja ? "読み込み中…" : "Loading…") : "")}
          </p>
          {stage && (
            <p>
              {stage} · {seconds}
              {ja ? "秒経過" : "s elapsed"}
            </p>
          )}
          {batch.length > 0 && (
            <p>
              <strong>{ja ? "今回の処理対象" : "Current batch"}</strong>　{describe(batch)}
            </p>
          )}
          {cache &&
            ids.map((id) => {
              const person = opponents.get(id);
              const { acts, best, peaks, bestLatest } = summarize(cache, id);
              return (
                <details key={id}>
                  <summary>
                    #{positions.get(id)} {person?.name} · {ja ? "全キャラ最高" : "Best"}{" "}
                    {best ? `${best.mr} (${best.name} · Act ${best.act})` : "—"} ·{" "}
                    {ja ? "対戦キャラ最高" : "Faced"}{" "}
                    {[...(person?.chars ?? [])]
                      .map(([char, name]) => {
                        const peak = peaks.get(char);
                        return `${name} ${peak ? `${peak.mr} (Act ${peak.act})` : "—"}`;
                      })
                      .join(" / ")}
                  </summary>
                  {bestLatest && (
                    <p>
                      {ja ? "直近MRの最大値" : "Highest latest MR"} {bestLatest.mr} (
                      {bestLatest.name} · Act {bestLatest.act})
                    </p>
                  )}
                  {!acts.size ? (
                    <p>{ja ? "保存済みの履歴なし" : "No saved history"}</p>
                  ) : (
                    <table>
                      <thead>
                        <tr>
                          <th>Act</th>
                          <th>{ja ? "キャラ" : "Character"}</th>
                          <th>{ja ? "最高MR" : "Peak MR"}</th>
                          <th>{ja ? "直近MR" : "Latest MR"}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...acts]
                          .sort(([a], [b]) => b - a)
                          .flatMap(([act, chars]) => {
                            const rows = [...chars].filter(
                              ([char, v]) => v.peak || v.latest || person?.chars.has(char),
                            );
                            return (rows.length ? rows : [...chars]).map(([char, v]) => (
                              <tr key={`${act}_${char}`}>
                                <td>{act}</td>
                                <td>{v.name}</td>
                                <td>
                                  {supportsPeak(act)
                                    ? show(v.peak)
                                    : ja
                                      ? "機能導入前"
                                      : "Not yet supported"}
                                </td>
                                <td>{show(v.latest)}</td>
                              </tr>
                            ));
                          })}
                      </tbody>
                    </table>
                  )}
                </details>
              );
            })}
        </>
      )}
    </section>
  );
}
