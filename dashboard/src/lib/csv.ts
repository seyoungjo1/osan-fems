// CSV 내보내기 (엑셀에서 한글이 깨지지 않도록 UTF-8 BOM 추가)
export function toCsv(head: string[], rows: (string | number | null | undefined)[][]): string {
  const esc = (v: string | number | null | undefined) => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [head, ...rows].map((r) => r.map(esc).join(",")).join("\r\n");
}

export function download(name: string, text: string, type = "text/csv;charset=utf-8") {
  const blob = new Blob([type.startsWith("text/csv") ? "\ufeff" + text : text], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export function downloadCsv(name: string, head: string[], rows: (string | number | null | undefined)[][]) {
  download(name, toCsv(head, rows));
}
