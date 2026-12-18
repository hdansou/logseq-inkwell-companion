import { describe, expect, it } from 'vitest'
import type { Db } from '../../types'
import { collect } from './collect'
import { RATING, refs, SHELF } from './fixtures'
import { type Ent, Unsupported } from './values'

describe('table-export collect (database step, stubbed datascriptQuery)', () => {
  // Book (210) with Novel (211) extending it; one Book row and one Novel row.
  const rowsByTag: Record<number, Ent[]> = {
    210: [
      {
        id: 1,
        uuid: 'r1',
        title: 'Middlemarch',
        tags: [{ id: 210 }],
        [RATING]: { id: 30 },
        [SHELF]: { id: 10 },
        'updated-at': 5,
      },
    ],
    211: [{ id: 2, uuid: 'r2', title: 'Piranesi', tags: [{ id: 211 }], [SHELF]: { id: 11 }, 'updated-at': 9 }],
  }
  const tagRefs: Ent[] = [
    { id: 210, uuid: 'u-book', title: 'Book' },
    { id: 211, uuid: 'u-novel', title: 'Novel' },
  ]
  const makeDb = (view: Ent): Db => ({
    q: async (query) => {
      if (query.includes('#uuid "v1"')) return [[view]]
      if (query.includes(':logseq.property.class/extends'))
        return [
          [211, 210],
          [210, 1],
        ]
      if (query.includes('[?b :block/tags ?t]')) {
        const ids = (/ground \[([\d ]+)\]/.exec(query)?.[1] ?? '').split(' ').map(Number)
        return ids.flatMap((id) => (rowsByTag[id] ?? []).map((r) => [r]))
      }
      if (query.includes('pull ?p'))
        return [
          [{ ident: RATING, title: 'Rating', ':logseq.property/type': 'number' }],
          [{ ident: SHELF, title: 'Shelf', ':logseq.property/type': 'default' }],
        ]
      if (query.includes('pull ?e')) return [...refs.values(), ...tagRefs].map((e) => [e])
      if (query.includes(':block/closed-value-property'))
        return [
          [11, 'a0'],
          [10, 'a1'],
        ]
      throw new Error(`unexpected query ${query}`)
    },
    dsl: async () => [],
    custom: async () => [],
  })
  const view = {
    uuid: 'v1',
    kind: 'tab' as const,
    titles: ['Name', 'Tags', 'Rating', 'Shelf'],
    search: '',
    title: 'All',
    count: null,
  }
  const tagView: Ent = {
    id: 99,
    uuid: 'v1',
    ':logseq.property.view/feature-type': 'class-objects',
    ':logseq.property/view-for': { id: 210 },
  }

  it('a tag table includes tags that extend it, sorted by core default, values resolved', async () => {
    const data = await collect(view, makeDb(tagView))
    expect(data.header).toEqual(['Name', 'Tags', 'Rating', 'Shelf'])
    expect(data.uuids).toEqual(['r2', 'r1'])
    expect(data.rows).toEqual([
      ['Piranesi', ['Novel'], null, 'Reading'],
      ['Middlemarch', ['Book'], 5, 'Done'],
    ])
  })

  it("the view's filters and sorting apply", async () => {
    const entity: Ent = {
      ...tagView,
      ':logseq.property.table/filters': { 'or?': false, filters: [[SHELF, 'is', ['u-done', 'u-reading']]] },
      ':logseq.property.table/sorting': [{ id: 'title', 'asc?': true }],
    }
    expect((await collect(view, makeDb(entity))).uuids).toEqual(['r1', 'r2'])
    const onlyDone = {
      ...entity,
      ':logseq.property.table/filters': { 'or?': false, filters: [[SHELF, 'is', ['u-done']]] },
    }
    expect((await collect(view, makeDb(onlyDone))).uuids).toEqual(['r1'])
  })

  it('only well-formed property idents go into the property query', async () => {
    const queries: string[] = []
    const db = makeDb(tagView)
    const bad = ':x] [(ground 1) ?p'
    const spy: Db = {
      ...db,
      q: (query) => {
        queries.push(query)
        return db.q(query)
      },
    }
    const row = rowsByTag[210]?.[0] as Ent
    row[bad] = 'v'
    try {
      await collect(view, spy)
    } finally {
      delete row[bad]
    }
    const propQuery = queries.find((q) => q.includes('pull ?p')) ?? ''
    expect(propQuery).toContain(RATING)
    expect(propQuery).not.toContain(bad)
  })

  it('other kinds of tables (references) are refused', async () => {
    const entity: Ent = { id: 99, uuid: 'v1', ':logseq.property.view/feature-type': 'linked-references' }
    await expect(collect(view, makeDb(entity))).rejects.toBeInstanceOf(Unsupported)
  })
})

describe('table-export collect, All pages (core 2.0.4 rules)', () => {
  const page = (id: number, title: string, updated: number, extra: Record<string, unknown> = {}): Ent => ({
    id,
    uuid: `p${id}`,
    title,
    name: title.toLowerCase(),
    tags: [{ id: 4 }],
    'updated-at': updated,
    ...extra,
  })
  const pages: Ent[] = [
    page(202, 'Alpha', 5, { alias: [{ id: 199 }] }),
    page(199, 'A1', 1),
    page(201, 'Beta', 3, { tags: [{ id: 204 }] }),
    page(204, 'Book', 1, { tags: [{ id: 2 }], ident: ':user.class/Book' }),
    page(210, 'Dec 18th, 2026', 1, { tags: [{ id: 167 }] }),
    page(300, 'Notes', 2),
    page(195, 'Secret', 1, { ':logseq.property/hide?': true }),
    page(215, 'Bin', 1, { ':logseq.property/deleted-at': 9, parent: { id: 190 } }),
    page(216, 'Bin child', 1, { parent: { id: 215 } }),
    page(24, 'Node order', 1, { ':logseq.property/built-in?': true, tags: [{ id: 3 }] }),
    page(230, 'Shelf', 1, { tags: [{ id: 3 }] }),
  ]
  // [block, page it references]
  const refs: [number, number][] = [
    [401, 202], // Notes: Alpha and Beta
    [401, 201],
    [402, 199], // Notes: A1
    [403, 202], // Notes: Alpha and A1, counted once for each
    [403, 199],
    [404, 202], // in the recycled page Bin
    [405, 201], // under a hidden block
    [406, 201], // Beta's own page
    [407, 204], // the tag page Book, from text
    [408, 202], // a view block for Alpha
  ]
  const blockPage: Record<number, number> = {
    401: 300,
    402: 300,
    403: 300,
    404: 215,
    405: 300,
    406: 201,
    407: 300,
    408: 300,
  }
  const children: Record<number, number[]> = { 215: [216, 404], 500: [405] }
  const tagEnts: Ent[] = [
    { id: 4, title: 'Page', ident: ':logseq.class/Page' },
    { id: 2, title: 'Tag', ident: ':logseq.class/Tag' },
    { id: 204, title: 'Book', ident: ':user.class/Book' },
    { id: 167, title: 'Journal', ident: ':logseq.class/Journal' },
  ]
  const ints = (query: string) => (/ground \[([\d ]+)\]/.exec(query)?.[1] ?? '').split(' ').map(Number)
  const allPagesView = (extra: Record<string, unknown> = {}): Ent => ({
    id: 99,
    uuid: 'v1',
    ':logseq.property.view/feature-type': 'all-pages',
    ...extra,
  })
  const makeDb = (view: Ent): Db => ({
    q: async (query) => {
      if (query.includes('#uuid "v1"')) return [[view]]
      if (query.includes('(pull ?p [*]) :where [?p :block/name]]')) return pages.map((p) => [p])
      if (query.includes(':logseq.class/Property'))
        return [
          [':logseq.class/Tag', 2],
          [':logseq.class/Property', 3],
        ]
      if (query.includes(':logseq.property/deleted-at')) return [[195], [215], [500], [24]]
      if (query.includes('[?c :block/parent ?p]'))
        return ints(query).flatMap((p) => (children[p] ?? []).map((c) => [c]))
      if (query.includes(':logseq.property/view-for ?v')) return [[408, 202]]
      if (query.includes('[?b :block/page ?pg]'))
        return refs.flatMap(([b]) => (blockPage[b] ? [[b, blockPage[b]]] : []))
      if (query.includes('[?b :block/refs ?p]')) return refs
      if (query.includes('pull ?p')) return []
      if (query.includes('pull ?e')) return tagEnts.map((e) => [e])
      if (query.includes(':block/closed-value-property')) return []
      throw new Error(`unexpected query ${query}`)
    },
    dsl: async () => [],
    custom: async () => [],
  })
  const view = {
    uuid: 'v1',
    kind: 'tab' as const,
    titles: ['Page name', 'Backlinks', 'Tags'],
    search: '',
    title: 'All',
    count: null,
  }

  it('lists the pages core lists, newest update first, ties by entity id descending', async () => {
    const data = await collect(view, makeDb(allPagesView()))
    expect(data.header).toEqual(['Page name', 'Backlinks', 'Tags'])
    expect(data.rows.map((r) => r[0])).toEqual(['Alpha', 'Beta', 'Notes', 'Dec 18th, 2026', 'Book', 'A1'])
  })

  it('Backlinks: refs to the page and its aliases, without hidden, recycled, own-page or own-view refs; tags show 0', async () => {
    const data = await collect(view, makeDb(allPagesView()))
    const count = Object.fromEntries(data.rows.map((r) => [r[0], r[1]]))
    // A1 also counts Alpha's view block: core skips a view's ref only for the page the view is for
    expect(count).toEqual({ Alpha: 4, A1: 5, Beta: 1, Book: 0, Notes: 0, 'Dec 18th, 2026': 0 })
    // Tags as the table shows them: #Page left out
    const tags = Object.fromEntries(data.rows.map((r) => [r[0], r[2]]))
    expect(tags).toMatchObject({ Alpha: [], Beta: ['Book'], Book: ['Tag'], 'Dec 18th, 2026': ['Journal'] })
  })

  it('sorts by Backlinks, and ignores filters on it as core does', async () => {
    const entity = allPagesView({
      ':logseq.property.table/sorting': [{ id: 'block.temp/refs-count', 'asc?': false }],
      ':logseq.property.table/filters': { 'or?': false, filters: [['block.temp/refs-count', '>', 3]] },
    })
    const data = await collect(view, makeDb(entity))
    expect(data.rows.map((r) => r[0])).toEqual(['A1', 'Alpha', 'Beta', 'Notes', 'Dec 18th, 2026', 'Book'])
  })
})
