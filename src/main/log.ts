import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** 单个日志文件的大小上限，超过后轮换成一份旧日志。 */
const MAX_BYTES = 1024 * 1024

type Level = 'INFO' | 'WARN' | 'ERROR'

/**
 * 主进程日志，写在用户数据目录的 logs/main.log。只记排错要用的事实：状态码、错误信息、
 * 去掉查询参数的地址。界面上的提示一闪而过，出了问题只能靠这里回看。
 */
class Log {
  private file: string | null = null

  /** 用户数据目录确定后调用；之前的日志请求被丢弃。 */
  init(dir: string): void {
    try {
      mkdirSync(dir, { recursive: true })
      this.file = join(dir, 'main.log')
    } catch {
      this.file = null
    }
  }

  get path(): string | null {
    return this.file
  }

  private write(level: Level, scope: string, message: string): void {
    if (!this.file) return
    const line = `${new Date().toISOString()} ${level} [${scope}] ${message.replace(/\r?\n/g, ' ')}\n`
    try {
      if (existsSync(this.file) && statSync(this.file).size > MAX_BYTES) {
        const previous = this.file.replace(/\.log$/, '.old.log')
        rmSync(previous, { force: true })
        renameSync(this.file, previous)
      }
      appendFileSync(this.file, line)
    } catch {
      // 日志写不进去不能影响功能。
    }
  }

  info(scope: string, message: string): void {
    this.write('INFO', scope, message)
  }

  warn(scope: string, message: string): void {
    this.write('WARN', scope, message)
  }

  error(scope: string, message: string): void {
    this.write('ERROR', scope, message)
  }
}

export const log = new Log()

/** 写进日志的地址去掉查询参数和片段：那里常放着签名、令牌之类的短期凭据。 */
export function safeUrl(url: string): string {
  return url.split(/[?#]/)[0]
}
