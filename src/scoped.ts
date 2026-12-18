import { type Access, type Scope } from './access.js';
import { type Entity, BookStack } from './bookstack.js';
import { AppError } from './errors.js';
import { type Credentials } from './store.js';

type Row = Record<string, unknown>;
const row = (v: unknown): Row =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : {};
const denied = () => new AppError('DOCUMENT_DENIED', 'Dokumentet er utenfor tildelt område.', 403);
const valid = (v: unknown) => Number.isSafeInteger(v) && Number(v) > 0;
function allowed(scopes: Scope[], kind: Entity, item: Row, nativeAllowed = false) {
  if (kind === 'shelves' || !valid(item.id)) return false;
  if (nativeAllowed) return true;
  const book = kind === 'books' ? item.id : item.book_id;
  return scopes.some(
    (s) =>
      s.book === book &&
      (s.page
        ? kind === 'pages' && s.page === item.id
        : s.chapter
          ? kind === 'chapters'
            ? s.chapter === item.id
            : kind === 'pages' && s.chapter === item.chapter_id
          : true),
  );
}
function summary(item: Row) {
  const { id, name, slug, book_id, chapter_id, url, updated_at } = item;
  return { id, name, slug, book_id, chapter_id, url, updated_at };
}
const entities = { book: 'books', chapter: 'chapters', page: 'pages' } as const;
function kindOf(v: unknown) {
  if (v === 'book' || v === 'chapter' || v === 'page') return entities[v];
}
export class ScopedBooks {
  constructor(
    private api: BookStack,
    private access: Access,
  ) {}
  private async check(
    c: Credentials,
    kind: Entity,
    id: number,
    scopes: Scope[],
    nativeAllowed = false,
  ) {
    if (kind === 'shelves' || (kind === 'books' && !allowed(scopes, kind, { id }, nativeAllowed)))
      throw denied();
    const item = row(await this.api.read(c, kind, id));
    if (item.id !== id || !allowed(scopes, kind, item, nativeAllowed)) throw denied();
    return item;
  }
  async read(c: Credentials, kind: Entity, id: number) {
    const item = await this.check(c, kind, id, this.access.read, this.access.nativeRead);
    // Never pass through nested search previews, relations or rendered page inclusions.
    if (kind === 'pages')
      return { ...summary(item), markdown: item.markdown, html: item.raw_html, tags: item.tags };
    const contents = kind === 'chapters' ? item.pages : item.contents;
    return {
      ...summary(item),
      description: item.description,
      contents: (Array.isArray(contents) ? contents : []).flatMap((value) => {
        const child = row(value),
          type = kind === 'chapters' ? 'pages' : kindOf(child.type);
        if (
          !type ||
          type === 'books' ||
          !allowed(this.access.read, type, child, this.access.nativeRead)
        )
          return [];
        if (kind === 'chapters' && (type !== 'pages' || child.chapter_id !== id)) return [];
        return [{ ...summary(child), kind: type }];
      }),
    };
  }
  private async filter(c: Credentials, response: unknown, kind?: Entity) {
    const source = row(response).data;
    if (!Array.isArray(source))
      throw new AppError('BOOKSTACK_BAD_RESPONSE', 'Ugyldig resultatliste.', 502);
    const data = [];
    for (const value of source) {
      let item = row(value);
      const type = kind ?? kindOf(item.type);
      if (!type || !valid(item.id)) continue;
      // Search often omits chapter_id. Resolve only candidates for a permitted chapter.
      if (
        type === 'pages' &&
        item.chapter_id === undefined &&
        this.access.read.some((s) => s.chapter && s.book === item.book_id)
      ) {
        const page = row(await this.api.read(c, 'pages', Number(item.id)));
        if (page.id !== item.id || page.book_id !== item.book_id) continue;
        item = page;
      }
      if (allowed(this.access.read, type, item, this.access.nativeRead))
        data.push({ ...summary(item), kind: type });
    }
    return { data };
  }
  async search(c: Credentials, q: string, page: number, count: number) {
    return this.filter(c, await this.api.search(c, q, page, count));
  }
  async list(c: Credentials, kind: Entity, offset: number, count: number) {
    if (kind === 'shelves') throw denied();
    return this.filter(c, await this.api.list(c, kind, offset, count), kind);
  }
  async create(c: Credentials, kind: Exclude<Entity, 'shelves'>, body: Row) {
    if (kind !== 'pages') throw denied();
    const chapter = body.chapter_id;
    const parent = await this.check(
      c,
      chapter ? 'chapters' : 'books',
      Number(chapter ?? body.book_id),
      this.access.write,
      this.access.nativeWrite,
    );
    const result = row(await this.api.create(c, kind, body));
    if (
      result.book_id !== (chapter ? parent.book_id : parent.id) ||
      (chapter && result.chapter_id !== chapter) ||
      !allowed(this.access.write, kind, result, this.access.nativeWrite)
    )
      throw new AppError('WRITE_UNKNOWN', 'Kontroller opprettelsen før nytt forsøk.', 502);
    return summary(result);
  }
  async update(c: Credentials, kind: Exclude<Entity, 'shelves'>, id: number, body: Row) {
    if (kind !== 'pages') throw denied();
    await this.check(c, kind, id, this.access.write, this.access.nativeWrite);
    const result = row(await this.api.update(c, kind, id, body));
    if (result.id !== id || !allowed(this.access.write, kind, result, this.access.nativeWrite))
      throw new AppError('WRITE_UNKNOWN', 'Kontroller oppdateringen før nytt forsøk.', 502);
    return summary(result);
  }
}
