import type { Firestore } from "firebase/firestore/lite";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  keyOf,
  limit,
  pending,
  type Sample,
  summarize,
  supportsPeak,
  validId,
} from "../domain/buckler/mrHistory";
import type { NormalizedMatch } from "../domain/buckler/types";
import { extractObservedPeaks } from "../domain/storage/historyImport";
import { loadHistory, saveHistory } from "../firebase/mrHistory";
import { useI18n } from "../i18n/useI18n";
import { backfillHistory, pageSize } from "./backfillHistory";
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
  const [attempts, setAttempts] = useState(new Map<string, number>());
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
    loadHistory(db, owner, ids)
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
  const jobs = pending(ids, current, cache ?? []).sort(
    (a, b) => (attempts.get(keyOf(a)) ?? 0) - (attempts.get(keyOf(b)) ?? 0),
  );
  function fetchLabel() {
    if (running) return ja ? "補完中…" : "Fetching…";
    if (!current) return ja ? "先に通常同期してください" : "Sync battles first";
    if (!ready) return ja ? "拡張 1.1.10 が必要" : "Connector 1.1.10 required";
    if (!cache) return "…";
    if (!jobs.length) return ja ? "取得済み" : "Up to date";
    const count = Math.min(limit, jobs.length);
    return ja
      ? `このページを補完（残り${jobs.length}件・次の${count}件）`
      : `Fetch ${count} of ${jobs.length} pending`;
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
      setCache(await loadHistory(db, owner, ids));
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
  async function run() {
    if (!admin || busy || !ready || !cache) return;
    const tasks = jobs.slice(0, limit);
    if (
      !tasks.length ||
      !window.confirm(
        ja
          ? `Bucklerで最大${tasks.length}回通信します。取得した相手のMR履歴をFirestoreに保存します。公開設定では履歴も公開されます。続けますか？`
          : `Make up to ${tasks.length} Buckler requests and save MR history in Firestore? History is public in public mode.`,
      )
    )
      return;
    setBusy(true);
    setRunning(true);
    setMessage("");
    try {
      const fresh = await loadHistory(db, owner, ids);
      const missing = new Set(pending(ids, current, fresh).map(keyOf));
      const remaining = tasks.filter((t) => missing.has(keyOf(t)));
      if (!remaining.length) {
        setCache(fresh);
        return;
      }
      const result = await requestHistory(owner, current, remaining);
      setAttempts((previous) => {
        const updated = new Map(previous);
        for (const task of remaining) updated.set(keyOf(task), (updated.get(keyOf(task)) ?? 0) + 1);
        for (const record of result.records) updated.delete(keyOf(record));
        return updated;
      });
      await saveHistory(db, owner, result.records);
      setCache(await loadHistory(db, owner, ids));
      setMessage(
        (ja ? "取得成功 " : "Fetched ") +
          result.records.length +
          "/" +
          remaining.length +
          (result.error
            ? ` · ${ja ? "取得失敗・未処理分は再試行可能 " : "Retry available "}${result.error}`
            : ""),
      );
    } catch (error) {
      setMessage(
        (ja ? "取得または保存に失敗 " : "Fetch or save failed ") +
          (error instanceof Error ? error.message : ""),
      );
    } finally {
      setRunning(false);
      setBusy(false);
    }
  }
  async function runAll() {
    if (!admin || busy || !ready || !cache || !current || controller.current) return;
    const count = opponents.size * pending(ids.slice(0, 1), current, []).length;
    if (
      !window.confirm(
        ja
          ? `全${opponents.size}人のMR履歴（最大${count}件）のうち未取得・更新対象だけをBucklerから取得し、Firestoreに保存します。通信失敗時は最大2回再試行します。公開設定では履歴も公開されます。完了までタブを開いてください。開始しますか？`
          : `Fetch missing or stale history for all ${opponents.size} opponents (up to ${count} entries, plus up to two retries per batch) and save to Firestore? History is public in public mode. Keep this tab open.`,
      )
    )
      return;
    const control = new AbortController();
    controller.current = control;
    setAuto("active");
    setBusy(true);
    setRunning(true);
    setMessage("");
    let completed = false;
    try {
      await backfillHistory({
        opponents: [...opponents.keys()],
        current,
        signal: control.signal,
        load: (group) => loadHistory(db, owner, group),
        request: (tasks) => requestHistory(owner, current, tasks),
        save: (records) => saveHistory(db, owner, records),
        progress: (index, done, total, retry) =>
          setProgress(
            ja
              ? `全ページ補完中　${index}/${Math.ceil(opponents.size / pageSize)}ページ・取得済み含む ${done}/${total}件${retry ? `・再試行 ${retry}/2` : ""}`
              : `Page ${index}/${Math.ceil(opponents.size / pageSize)} · ${done}/${total} including cached${retry ? ` · Retry ${retry}/2` : ""}`,
          ),
      });
      completed = !control.signal.aborted;
      setMessage(
        completed
          ? ja
            ? "全ページの補完が完了しました"
            : "All pages complete"
          : ja
            ? "一時停止中。保存済みの分は再開時にスキップします。"
            : "Paused. Saved entries will be skipped on resume.",
      );
    } catch (error) {
      setMessage(
        (ja
          ? "自動補完を停止しました。原因を確認して再開してください。 "
          : "Stopped. Check the error before resuming. ") +
          (error instanceof Error ? error.message : ""),
      );
    } finally {
      try {
        setCache(await loadHistory(db, owner, ids));
      } catch {
        setCache(null);
        setMessage(
          ja
            ? "履歴を再読み込みできません。開き直してください。"
            : "Reload failed. Reopen to retry.",
        );
      }
      controller.current = null;
      setAuto(completed ? "idle" : "paused");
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
                onClick={() => void run()}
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
                  onClick={() => void runAll()}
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
          {cache &&
            ids.map((id) => {
              const person = opponents.get(id);
              const { acts, best, peaks, bestLatest } = summarize(cache, id);
              return (
                <details key={id}>
                  <summary>
                    {person?.name} · {ja ? "全キャラ最高" : "Best"}{" "}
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
