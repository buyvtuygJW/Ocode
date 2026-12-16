import { stripVTControlCharacters } from "node:util"

// Scan the full recording, not just its head and tail. A diagnostic is evidence
// to preserve output, not proof the process failed. Its exit status stays stock.
const alert = /^(?:(?:\[(?:warn(?:ing)?|error|fatal)\]|(?:warn(?:ing)?|error|fatal)(?:\s+TS\d+)?:)|(?:npm\s+(?:warn|error)|\(fail\)|FAIL(?:ED)?|✖)\s+(?!0\b)\S|not ok\b(?!.*\s#\s*(?:TODO|SKIP)\b)|Traceback \(most recent call last\)|(?:[\w.-]+(?:Error|Exception)):\s|\S.*?\(\d+,\d+\):\s+error TS\d+:|(?:ℹ|#)\s*fail\s+[1-9]\d*\b|(?:Tests:\s*)?[1-9]\d*\s+fail(?:ed)?\b)/i
export class CleanPreview {
  diagnostic = false
  private head = Buffer.alloc(0)
  private tail = Buffer.alloc(0)
  private prefix = ""
  static fits(text: string) {
    return Buffer.byteLength(text) <= 8192 && text.split("\n").length - Number(text.endsWith("\n")) <= 120
  }
  push(text: string) {
    const bytes = Buffer.from(text)
    if (this.head.length < 4096) this.head = Buffer.concat([this.head, bytes.subarray(0, 4096 - this.head.length)])
    this.tail = Buffer.from(Buffer.concat([this.tail, bytes.subarray(-4096)]).subarray(-4096))
    for (const [i, line] of text.split("\n").entries()) {
      this.prefix = (i === 0 ? this.prefix : "") + line.slice(0, 4096)
      this.prefix = this.prefix.slice(0, 4096)
      if (alert.test(stripVTControlCharacters(this.prefix).trimStart())) { this.diagnostic = true; break }
    }
  }
  preview(file: string, notice = "clean output shortened; full output saved to") {
    let b=0
    // Streaming decode leaves an incomplete UTF-8 suffix pending.
    const head=new TextDecoder().decode(this.head,{stream:true})
    while (b<this.tail.length && (this.tail[b]! & 192) === 128) b++
    const first=head.replace(/\r?\n$/, "").split("\n").slice(0,60).join("\n")
    const last=this.tail.subarray(b).toString().replace(/\r?\n$/, "").split("\n").slice(-60).join("\n")
    return `${first}\n\n[${notice} ${file}]\n\n${last}`
  }
}
