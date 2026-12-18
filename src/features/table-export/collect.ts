// The database step: a view's rows, columns, filters and sort, read through the injected Db.
import type { Db } from '../../types'
import type { Out } from './format'
import {
  type Ctx,
  type Ent,
  type Filters,
  mapColumns,
  type Prop,
  resolve,
  rowMatches,
  type Sorting,
  sortRows,
  Unsupported,
} from './values'
import type { View } from './view'

export interface Table {
  header: string[]
  rows: Out[][]
  uuids: (string | undefined)[]
}

const edn = (s: string) => JSON.stringify(s)
const ground = (xs: (string | number)[]) => `[${xs.join(' ')}]`
const uuidList = (uuids: string[]) => ground(uuids.map((u) => `#uuid ${edn(u)}`))
/** A keyword as Logseq makes property idents (`:user.property/rating-x`): safe to put in a query unquoted. */
const IDENT = /^:[\p{L}\p{N}_.*+!?<>=-]+(\/[\p{L}\p{N}_.*+!?<>=-]+)?$/u
const REF_PULL = '[:db/id :db/ident :block/uuid :block/title :logseq.property/value :block/journal-day]'

/** The first column of each result row (the pulled entity). */
async function pulled<T = Ent>(db: Db, query: string): Promise<T[]> {
  return ((await db.q(query)) ?? []).map((r) => r[0] as T).filter(Boolean)
}

export const pullByUuid = async (db: Db, uuid: string): Promise<Ent | undefined> =>
  (await pulled(db, `[:find (pull ?b [*]) :where [?b :block/uuid #uuid ${edn(uuid)}]]`))[0]

/** Every tag that is `tagId` or extends it, at any depth. */
async function tagAndDescendants(db: Db, tagId: number): Promise<number[]> {
  const pairs = ((await db.q('[:find ?c ?p :where [?c :logseq.property.class/extends ?p]]')) ?? []) as [
    number,
    number,
  ][]
  const ids = new Set([tagId])
  for (let grew = true; grew; ) {
    grew = false
    for (const [c, p] of pairs) {
      if (ids.has(p) && !ids.has(c)) {
        ids.add(c)
        grew = true
      }
    }
  }
  return [...ids]
}

/** A query table's rows: its query re-run (simple or advanced), in the order the query returned them. */
async function queryRows(db: Db, view: Ent): Promise<Ent[]> {
  const ref = view[':logseq.property/query'] as { id: number } | undefined
  const [query] = ref ? await pulled(db, `[:find (pull ?b [*]) :where [(ground ${ref.id}) ?b] [?b :block/uuid]]`) : []
  const text = query?.title
  if (!text) throw new Unsupported('this query (no query text)')
  const result = (await (/^\s*[[{]/.test(text) ? db.custom(text) : db.dsl(text))) ?? []
  const uuids = result.flat().flatMap((b) => ((b as Ent | null)?.uuid ? [(b as Ent).uuid as string] : []))
  if (!uuids.length) return []
  const rows = await pulled(
    db,
    `[:find (pull ?b [*]) :where [(ground ${uuidList(uuids)}) [?u ...]] [?b :block/uuid ?u]]`,
  )
  // Ties in the sort keep the order core got them in: the query's result order
  const at = new Map(uuids.map((u, i) => [u, i]))
  return rows.sort((a, b) => (at.get(a.uuid ?? '') ?? 0) - (at.get(b.uuid ?? '') ?? 0))
}

/** A tag table's rows: objects of the tag and of every tag extending it, in entity order (as core). */
async function tagRows(db: Db, view: Ent): Promise<Ent[]> {
  const tags = await tagAndDescendants(db, (view[':logseq.property/view-for'] as { id: number }).id)
  const rows = await pulled(db, `[:find (pull ?b [*]) :where [(ground ${ground(tags)}) [?t ...]] [?b :block/tags ?t]]`)
  return rows.sort((a, b) => a.id - b.id)
}

const ids = (refs: unknown): number[] =>
  (Array.isArray(refs) ? refs : refs ? [refs] : []).map((r) => (r as { id: number }).id)
const pairs = async <K = number>(db: Db, query: string) => ((await db.q(query)) ?? []) as [K, number][]

/** Hidden or recycled entities and everything under them (core's `get-exclude-page-ids`, `hidden-eid-pred`). */
async function hiddenIds(db: Db): Promise<Set<number>> {
  const roots = ((await db.q(
    '[:find ?e :where (or [?e :logseq.property/hide? true] [?e :logseq.property/deleted-at _])]',
  )) ?? []) as [number][]
  const hidden = new Set(roots.map(([e]) => e))
  for (let level = [...hidden]; level.length; ) {
    const found = ((await db.q(`[:find ?c :where [(ground ${ground(level)}) [?p ...]] [?c :block/parent ?p]]`)) ??
      []) as [number][]
    level = found.map(([c]) => c).filter((c) => !hidden.has(c))
    for (const c of level) hidden.add(c)
  }
  return hidden
}

/**
 * The All pages table's rows (core `get-entities-for-all-pages`): every page with a name except built-ins, property
 * pages, and hidden or recycled pages and pages under them. Each row gets `refs-count`, the Backlinks column.
 */
async function allPagesRows(db: Db): Promise<Ent[]> {
  const classes = new Map(
    await pairs<string>(
      db,
      '[:find ?i ?e :where [?e :db/ident ?i] [(contains? #{:logseq.class/Property :logseq.class/Tag} ?i)]]',
    ),
  )
  const isA = (e: Ent, cls: string) => ids(e.tags).includes(classes.get(cls) ?? Number.NaN)
  const hidden = await hiddenIds(db)
  const pages = (await pulled(db, '[:find (pull ?p [*]) :where [?p :block/name]]')).filter(
    (p) => !hidden.has(p.id) && !p[':logseq.property/built-in?'] && !isA(p, ':logseq.class/Property'),
  )
  const refsCount = await backlinks(db, pages, hidden)
  // Tag pages show 0: core skips counting them (the worker's `block-refs-count`)
  for (const p of pages) p['refs-count'] = isA(p, ':logseq.class/Tag') ? 0 : (refsCount.get(p.id) ?? 0)
  return pages
}

/**
 * Backlinks per page, as core's `get-block-refs-count`: refs to the page and to each of its aliases (a block that
 * names both counts twice), without refs from the page or its aliases themselves, from hidden or recycled blocks, or
 * from the page's own views.
 */
async function backlinks(db: Db, pages: Ent[], hidden: Set<number>): Promise<Map<number, number>> {
  const refs = await pairs(db, '[:find ?b ?p :where [?p :block/name] [?b :block/refs ?p]]')
  const pageOf = new Map(
    await pairs(db, '[:find ?b ?pg :where [?p :block/name] [?b :block/refs ?p] [?b :block/page ?pg]]'),
  )
  const viewFor = new Map(
    await pairs(db, '[:find ?b ?v :where [?p :block/name] [?b :block/refs ?p] [?b :logseq.property/view-for ?v]]'),
  )
  const refsTo = new Map<number, number[]>()
  for (const [b, p] of refs) refsTo.set(p, [...(refsTo.get(p) ?? []), b])
  const aliases = new Map<number, Set<number>>()
  const link = (a: number, b: number) => aliases.set(a, (aliases.get(a) ?? new Set()).add(b))
  for (const p of pages)
    for (const a of ids(p.alias)) {
      link(p.id, a)
      link(a, p.id)
    }
  const counts = new Map<number, number>()
  for (const p of pages) {
    const own = new Set([p.id, ...(aliases.get(p.id) ?? [])])
    let n = 0
    for (const target of own)
      for (const b of refsTo.get(target) ?? []) {
        const pg = pageOf.get(b)
        if (own.has(b) || (pg !== undefined && (own.has(pg) || hidden.has(pg))) || hidden.has(b)) continue
        if (viewFor.get(b) === p.id) continue
        n++
      }
    counts.set(p.id, n)
  }
  return counts
}

/** Every entity a cell, filter or sort can point at, fetched once. */
async function context(db: Db, rows: Ent[], filters: Filters | undefined, props: Prop[]): Promise<Ctx> {
  const filterList = filters?.filters ?? []
  const refIds = new Set<number>()
  const addRef = (v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v) && 'id' in v) refIds.add((v as { id: number }).id)
  }
  for (const r of rows) for (const v of Object.values(r)) for (const x of Array.isArray(v) ? v : [v]) addRef(x)
  for (const [, , m] of filterList) addRef(m)
  const refs = refIds.size
    ? await pulled(
        db,
        `[:find (pull ?e ${REF_PULL}) :where [(ground ${ground([...refIds])}) [?e ...]] [?e :block/uuid]]`,
      )
    : []
  const matchUuids = [
    ...new Set(filterList.flatMap(([, , m]) => (Array.isArray(m) ? m.filter((x) => typeof x === 'string') : []))),
  ]
  const byUuid = matchUuids.length
    ? await pulled(
        db,
        `[:find (pull ?e ${REF_PULL}) :where [(ground ${uuidList(matchUuids)}) [?u ...]] [?e :block/uuid ?u]]`,
      )
    : []
  const choices = ((await db.q(
    '[:find ?v ?order :where [?v :block/closed-value-property _] [?v :block/order ?order]]',
  )) ?? []) as [number, string | number][]
  return {
    refs: new Map(refs.map((e) => [e.id, e])),
    byUuid: new Map(byUuid.map((e) => [e.uuid ?? '', e])),
    choiceOrder: new Map(choices),
    types: new Map(props.map((p) => [p.ident, p[':logseq.property/type'] ?? ''])),
  }
}

const isBacklinks = (key: string | null) => key == null || key.endsWith('refs-count')
/** Core drops filters on Backlinks (and with no property) before it filters (`view-resource-filters`). */
const backlinkFiltersDropped = (f: Filters | undefined): Filters | undefined =>
  f?.filters ? { ...f, filters: f.filters.filter(([key]) => !isBacklinks(key)) } : f

/** Everything needed to export one view: the header on screen, and every row the table has, filtered and sorted. */
export async function collect(view: View, db: Db): Promise<Table> {
  const entity = await pullByUuid(db, view.uuid)
  if (!entity) throw new Unsupported('this table (its view was not found)')
  let rows: Ent[]
  const type = entity[':logseq.property.view/feature-type']
  if (view.kind === 'query') rows = await queryRows(db, entity)
  else if (type === 'class-objects') rows = await tagRows(db, entity)
  else if (type === 'all-pages') rows = await allPagesRows(db)
  else throw new Unsupported('this kind of table')

  const propKeys = [...new Set(rows.flatMap((r) => Object.keys(r).filter((k) => IDENT.test(k))))]
  const props = propKeys.length
    ? await pulled<Prop>(
        db,
        `[:find (pull ?p [:db/ident :block/title :logseq.property/type]) :where [(ground ${ground(propKeys)}) [?i ...]] [?p :db/ident ?i]]`,
      )
    : []
  const columns = mapColumns(view.titles, props)
  const filters = backlinkFiltersDropped(entity[':logseq.property.table/filters'] as Filters | undefined)
  const ctx = await context(db, rows, filters, props)
  const sorting = (entity[':logseq.property.table/sorting'] as Sorting[] | undefined)?.map((k) =>
    isBacklinks(k.id) ? { ...k, id: 'refs-count' } : k,
  )
  const kept = sortRows(
    rows.filter((r) => rowMatches(r, filters, view.search, ctx)),
    sorting,
    ctx,
    view.kind === 'query' ? undefined : 'eid',
  )
  return {
    header: columns.map((c) => c.title),
    rows: kept.map((r) => columns.map((c) => resolve(r[c.key], c.type, ctx.refs))),
    uuids: kept.map((r) => r.uuid),
  }
}
