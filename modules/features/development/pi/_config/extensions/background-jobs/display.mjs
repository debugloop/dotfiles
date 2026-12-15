import { stripVTControlCharacters } from "node:util";

export function jobBadge(records) {
  const active = records.filter(record => !record.recovered && record.state !== "terminal").length;
  return active ? `▶ ${active}` : "";
}

// Decorate only spare border cells. Never add a row or displace editor text,
// working status, scroll indicators or another custom editor's content.
export function borderBadge(lines, width, badge, style, truncate, measure) {
  if (!badge || !lines.length) return lines;
  const suffix = ` ${badge} ─`;
  const size = measure(suffix);
  const spare = stripVTControlCharacters(lines[0]).match(/─+$/)?.[0].length ?? 0;
  if (size > spare || size > width) return lines;
  return [truncate(lines[0], width - size, "") + style(suffix), ...lines.slice(1)];
}

function age(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return `${Math.max(0, Math.floor(ms / 1000))}s`;
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

function clock(ms) {
  const time = new Date(ms);
  return `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
}

export function runningRows(records, now) {
  return records
    .filter(record => !record.recovered && record.state !== "terminal")
    .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at))
    .map(record => ({
      label: record.label,
      state: record.state,
      started: clock(Date.parse(record.started_at)),
      age: age(now - Date.parse(record.started_at)),
      command: record.command.replace(/\s+/g, " ").trim(),
      flags: [record.stream ? "stream" : "", record.restartable ? "restartable" : ""].filter(Boolean).join(" "),
    }));
}

const COLUMNS = ["Job", "State", "Started", "Runs", "Flags"];

// A table of the running jobs: one line with the job's facts, one dim line with its command.
export function runningTable(rows, width, style, truncate, measure) {
  const cells = rows.map(row => [row.label, row.state, row.started, row.age, row.flags]);
  const widths = COLUMNS.map((name, i) => Math.max(measure(name), ...cells.map(row => measure(row[i]))));
  const gap = "  ";
  const fixed = widths.slice(1).reduce((a, b) => a + b + gap.length, 0);
  widths[0] = Math.max(8, Math.min(widths[0], width - 2 - fixed));
  const line = values => truncate(" " + values.map((value, i) => {
    const text = truncate(value, widths[i], "…");
    return text + " ".repeat(Math.max(0, widths[i] - measure(text)));
  }).join(gap).trimEnd(), width, "");
  const out = [style.border("─".repeat(width)), style.muted(line(COLUMNS))];
  if (!rows.length) out.push(style.dim(" No running jobs."));
  rows.forEach((row, index) => {
    out.push(line(cells[index]));
    out.push(style.dim(truncate(`   └ ${row.command}`, width, "…")));
  });
  out.push(style.border("─".repeat(width)));
  return out;
}
