// Read declarative Agent Skills only. Bundled scripts are never loaded or executed.
import yaml from 'js-yaml'
type Row=Record<string,any>
export function parseSkill(markdown:string){
  const parts=/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(markdown)
  if(!parts||parts[1].length>32000)throw Error('SKILL.md 需要 YAML 头和 Markdown 正文')
  let meta:Row
  try{meta=yaml.load(parts[1],{schema:yaml.JSON_SCHEMA}) as Row}catch{throw Error('无效的 SKILL.md YAML')}
  const {name,description,compatibility,metadata}=meta??{}
  if(typeof name!=='string'||name.length>64||! /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name))
    throw Error('技能名须为 1–64 位小写字母、数字或单连字符，不能使用系统保留名')
  if(typeof description!=='string'||!description.trim()||description.length>1024)throw Error('description 需为 1–1024 字符')
  if(compatibility!==undefined&&(typeof compatibility!=='string'||compatibility.length>500))throw Error('compatibility 无效')
  if(metadata!==undefined&&(!metadata||typeof metadata!=='object'||Array.isArray(metadata)||Object.values(metadata).some(v=>typeof v!=='string')))throw Error('metadata 需要字符串键值对')
  for(const key of ['license','allowed-tools'])if(key in meta&&typeof meta[key]!=='string')throw Error(key+' 必须是字符串')
  return {skillName:name as string,header:parts[1],guide:parts[2],when:description as string}
}
export function skillName(r:Row):string{return r.skillName||'workflow-'+r.id}
export function skillDoc(r:Row):string{
  const header=r.header||'name: '+skillName(r)+'\ndescription: '+JSON.stringify(r.when||r.title||skillName(r))
  return '---\n'+header+'\n---\n'+(r.body||'')
}
