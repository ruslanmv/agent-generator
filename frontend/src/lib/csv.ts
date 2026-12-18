// CSV for exports made in the browser from API responses (save with `fs.saveFile`).

/** RFC 4180 CSV. Cells starting with =, +, - or @ get a leading ' so spreadsheets do not evaluate them. */
export function toCsv<T extends object>(rows: T[], columns: (keyof T & string)[]): string {
  const cell = (value: unknown): string => {
    let text = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [
    columns.join(','),
    ...rows.map((row) => columns.map((column) => cell((row as Record<string, unknown>)[column])).join(',')),
  ];
  return `${lines.join('\r\n')}\r\n`;
}
