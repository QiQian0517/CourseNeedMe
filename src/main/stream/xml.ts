/**
 * 极简 XML 解析器，只为读取 DASH 的 MPD 清单。
 * 不做 DTD / 命名空间校验，但正确处理属性引号、注释、CDATA 与常见实体。
 */
export interface XmlElement {
  name: string
  attrs: Record<string, string>
  children: XmlElement[]
  text: string
}

const TOKEN_RE =
  /(?<decl><\?[\s\S]*?\?>|<!--[\s\S]*?-->|<![^>]*>)|(?<cdata><!\[CDATA\[[\s\S]*?\]\]>)|(?<close><\/[\w.:-]+\s*>)|(?<open><(?<name>[\w.:-]+)(?<attrs>(?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(?<self>\/?)>)|(?<text>[^<]+)/g
const ATTR_RE = /(?<name>[\w.:-]+)\s*=\s*(?:"(?<double>[^"]*)"|'(?<single>[^']*)')/g

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

function decodeEntities(value: string): string {
  if (!value.includes('&')) return value
  return value.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (whole, entity: string) => {
    const e = entity.toLowerCase()
    if (e[0] === '#') {
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : whole
    }
    return ENTITIES[e] ?? whole
  })
}

export function parseXml(text: string): XmlElement {
  const root: XmlElement = { name: '#root', attrs: {}, children: [], text: '' }
  const stack: XmlElement[] = [root]
  const re = new RegExp(TOKEN_RE.source, 'g')
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    const top = stack[stack.length - 1]
    const groups = match.groups ?? {}
    if (groups.open !== undefined) {
      const el: XmlElement = { name: groups.name, attrs: {}, children: [], text: '' }
      ATTR_RE.lastIndex = 0
      let attr: RegExpExecArray | null
      while ((attr = ATTR_RE.exec(groups.attrs ?? ''))) {
        const a = attr.groups ?? {}
        el.attrs[a.name] = decodeEntities(a.double ?? a.single ?? '')
      }
      top.children.push(el)
      if (!groups.self) stack.push(el)
    } else if (groups.close !== undefined) {
      if (stack.length > 1) stack.pop()
    } else if (groups.cdata !== undefined) {
      top.text += match[0].slice(9, -3)
    } else if (groups.text !== undefined) {
      top.text += decodeEntities(groups.text)
    }
  }
  return root
}

/** 去掉命名空间前缀后的元素名。 */
export function localName(name: string): string {
  const i = name.indexOf(':')
  return i === -1 ? name : name.slice(i + 1)
}

export function childrenNamed(el: XmlElement | undefined | null, ...names: string[]): XmlElement[] {
  if (!el) return []
  const wanted = new Set(names)
  return el.children.filter((c) => wanted.has(localName(c.name)))
}

export function childNamed(el: XmlElement | undefined | null, ...names: string[]): XmlElement | undefined {
  return childrenNamed(el, ...names)[0]
}

/** 是否存在任意深度的指定名称后代元素。 */
export function hasDescendant(el: XmlElement, name: string): boolean {
  return el.children.some((c) => localName(c.name) === name || hasDescendant(c, name))
}
