import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Ridibooks (ridibooks.com), as the Ridibooks extension of Keiyoushi (src/ko/ridibooks of keiyoushi/extensions-source,
 * 2026-12) and HaruNeko read it: the list comes from the comic categories of api.ridibooks.com, the episodes of a series
 * from the GraphQL query of the book page (a random UUID as the cell id, pages of 100), the pages from
 * /api/web-viewer/generate. A manga is the id of one of its books, as before.
 */

const API = 'https://api.ridibooks.com';
const BOOK_API = 'https://book-api.ridibooks.com';

// webtoon, comic series, comic e-book, BL webtoon, BL comic e-book (the novels are left out)
const CATEGORIES = ['1600', '6100', '1500', '4250', '4200'];
const PAGE_SIZE = 60;
const EPISODE_PAGE_SIZE = 100;

const EPISODES_QUERY = `query BooksDetailEpisodeBooks($id: UUID!, $context: BookDetailHomeEpisodeBookListCellContext!) {
  riGrid {
    cells {
      bookDetailHome {
        episodeBookListCell(id: $id, context: $context) {
          cell {
            ... on BookDetailHomeEpisodeBookList {
              books {
                bookId
                title
              }
              pagination {
                nextPage {
                  offset
                }
              }
            }
          }
        }
      }
    }
  }
}`;

export default class Ridibooks extends Connector {
    constructor() {
        super();
        this.id = 'ridibooks';
        this.label = 'Ridibooks (Korean)';
        this.tags = ['webtoon', 'korean'];
        this.url = 'https://ridibooks.com';
        this.links = {
            login: `${this.url}/account/login`,
        };
        this.apiUrl = API;
    }

    async _getMangaFromURI(uri) {
        const id = uri.pathname.match(/\/books\/(\d+)/)[1];
        const book = await this.fetchJSON(
            new Request(`${BOOK_API}/books/${id}`, this.requestOptions),
        );
        const series = book.series && book.series.property && book.series.property.title;
        return new Manga(this, id, (series || book.title.main).trim());
    }

    async _getMangas() {
        // a series shows up with each of its books, it is kept once (with the id of the first book)
        const mangas = new Map();
        for (const category of CATEGORIES) {
            for (let offset = 0, run = true; run; offset += PAGE_SIZE) {
                const uri = new URL('/v2/category/books', API);
                uri.search = new URLSearchParams({
                    platform: 'web',
                    tab: 'books',
                    category_id: category,
                    order_by: 'popular',
                    limit: PAGE_SIZE,
                    offset,
                }).toString();
                const { data } = await this.fetchJSON(new Request(uri, this.requestOptions));
                for (const { book } of data.items) {
                    const key = book.serial ? book.serial.serialId : book.bookId;
                    if (!mangas.has(key)) {
                        mangas.set(key, {
                            id: book.bookId,
                            title: ((book.serial && book.serial.title) || book.title).trim(),
                        });
                    }
                }
                run = data.items.length > 0 && Boolean(data.pagination.nextPage);
            }
        }
        return [...mangas.values()];
    }

    async _getChapters(manga) {
        // the website sends a random UUID per page load as the cell id
        const cellId = crypto.randomUUID();
        const chapters = [];
        for (let offset = 0; offset !== undefined;) {
            const data = await this.fetchGraphQL(
                new URL('/graphql', this.url),
                'BooksDetailEpisodeBooks',
                EPISODES_QUERY,
                {
                    id: cellId,
                    context: {
                        bookId: manga.id,
                        pagination: { offset, limit: EPISODE_PAGE_SIZE },
                        deviceType: 'DESKTOP',
                        order: 'LATEST',
                        tabType: 'BUY',
                    },
                },
            );
            const cell = data.riGrid.cells.bookDetailHome.episodeBookListCell.cell;
            if (!cell) {
                break;
            }
            chapters.push(
                ...cell.books.map((book) => ({
                    id: book.bookId,
                    title: book.title.replace(manga.title, '').trim() || book.title.trim(),
                })),
            );
            const next = cell.pagination && cell.pagination.nextPage;
            offset = next && next.offset > offset ? next.offset : undefined;
        }
        // a book that is not part of a series is its only chapter
        return chapters.length ? chapters : [{ id: manga.id, title: manga.title }];
    }

    async _generateViewer(chapter) {
        const request = new Request(new URL('/api/web-viewer/generate', this.url), {
            ...this.requestOptions,
            method: 'POST',
            body: JSON.stringify({ book_id: chapter.id }),
        });
        request.headers.set('content-type', 'application/json');
        request.headers.set('x-referer', `${this.url}/books/${chapter.id}`);
        // errors are answered with a JSON body too
        return (await fetch(request)).json();
    }

    // renew the access token of a logged in session (Keiyoushi: refreshToken)
    async _refreshToken() {
        const request = new Request(new URL('/apps/books/auth/token', this.url), {
            ...this.requestOptions,
            method: 'POST',
            body: JSON.stringify({ grant_type: 'refresh_token' }),
        });
        request.headers.set('content-type', 'application/json');
        return (await fetch(request)).ok;
    }

    async _getPages(chapter) {
        let result = await this._generateViewer(chapter);
        const code = () => result.error && result.error.code;
        if (code() === 'NOT_AUTHORIZED' && (await this._refreshToken())) {
            result = await this._generateViewer(chapter);
        }
        if (!result.success) {
            switch (code()) {
                case 'INVALID_ACCESS':
                    return [];
                case 'NOT_AUTHORIZED':
                    throw new Error(
                        `The chapter '${chapter.title}' is not available: log in on the website to read it!`,
                    );
                case 'ADULT_VERIFICATION_REQUIRED':
                    throw new Error(
                        `The chapter '${chapter.title}' needs the age verification of Ridibooks: verify it on the website!`,
                    );
                default:
                    throw new Error(`${result.message || code()}`);
            }
        }
        return result.data.pages.map((page) => new URL(page.src, this.url).href);
    }
}
