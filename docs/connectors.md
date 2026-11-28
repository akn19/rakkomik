# Adding a website

A website is one module in `src/web/mjs/connectors/`. The engine lists that folder at runtime, imports every
`*.mjs` file and registers the default export; no list has to be edited.

```js
import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class Example extends Connector {

    constructor() {
        super();
        super.id = 'example';          // unique; also the name of the icon file
        super.label = 'Example';
        this.tags = [ 'manga', 'english' ];
        this.url = 'https://example.org';
    }

    async _getMangas() {
        // the manga list: [ { id, title }, ... ]
    }

    async _getChapters(manga) {
        // the chapters of `manga` (`manga.id` tells which): [ { id, title }, ... ]
    }

    async _getPages(chapter) {
        // the image links of `chapter`: [ 'https://...', ... ]
    }

    async _getMangaFromURI(uri) {
        // a manga from a link (the paste feature): return new Manga(this, id, title);
    }
}
```

`_getMangas`, `_getChapters` and `_getPages` are required, `_getMangaFromURI` makes links work. A website that
cannot list its manga (too large, or no list at all) implements only `_getMangaFromURI`; the user then pastes links.

## Helpers of the base class

| Helper | Use |
|---|---|
| `fetchDOM(request, selector)` | the elements of an HTML page that match a CSS selector |
| `fetchJSON(request)` | a JSON response |
| `fetchRegex(request, regex)` | the matches of a regular expression in the response text |
| `fetchGraphQL(request, operationName, query, variables)` | a GraphQL operation |
| `fetchPROTO(request, protoTypes, rootType)` | a Protocol Buffers response |
| `getAbsolutePath(reference, base)` | resolve a link against a base |
| `wait(ms)` | pause between requests of a site that limits the rate |

While the user updates the manga list, the helpers count the requests they complete: `connector.updateProgress` is
`{ requests, startedAt }` during an update and `undefined` otherwise, and the user interface shows the count and the
elapsed time (the total is not known, so there is no percentage). A connector that calls `fetch()` itself is not
counted and shows only the elapsed time, so prefer the helpers.

Create requests with `new Request(url, this.requestOptions)`; the options carry the credentials and the default
headers. The `x-` headers (`x-referer`, `x-origin`, `x-cookie`, `x-user-agent`, ...) are turned into real headers by
the main process, see [architecture](architecture.md#requests-and-interstitials). Interstitials are handled below
`fetch()`; a connector does not deal with them. A connector for a site that needs no cookie from its pages overrides
`_initializeConnector()` with nothing: the default loads the home page of the site in a window to get the cookies of its
checks, and a page that takes a window with blocked advertisements for a browser with a blocking extension (Lunar does)
closes it. `Engine.Request.fetchUI` loads such a page without the list of blocked addresses with the preference
`{ blacklist: false }`.

## Images that need more than a link

When an image needs a special request (headers, a token, decryption), return a `connector://` link instead:
`this.createConnectorURI(payload)` encodes the payload, and the engine calls `_handleConnectorURI(payload)` of the
connector to produce the image data when the link is requested. Override `_handleConnectorURI` to do the request.

## Novels

A novel is text, never an image. Take the text of a chapter from its page with `Engine.Request.fetchNovel` and return
the result as the only page of the chapter:

```js
async _getPages(chapter) {
    const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
    return [ await Engine.Request.fetchNovel(request, 'div.entry-content', { obstacles: 'div.ad', ignoredTexts: [ this.url ] }) ];
}
```

The second parameter selects the element that holds the text. The options are optional: `obstacles` selects what in it
is no part of the text (advertisements), `ignoredTexts` lists paragraphs that are no part of the text either (a site
that signs every chapter with its address). Hidden text (`display: none`, `visibility: hidden`) is never taken, and the
page may fill the text in after it loaded. Illustrations in the text are downloaded with `this.requestOptions` when
the chapter is stored. The engine stores the chapter as an EPUB or a PDF; a connector does not deal with formats.

## Settings of a connector

`this.config` declares settings that appear in the settings of the application, for example a login:

```js
this.config = {
    username: { label: 'Email', description: 'Email of your account', input: 'text', value: '' },
    password: { label: 'Password', description: 'Password of your account', input: 'password', value: '' }
};
```

`_onSettingsChanged()` runs when the user saved them.

## Families of websites

Many websites run the same software. `connectors/templates/` holds a base class per family (for example
`FoolSlide`, `HeanCms`, `WordPressMadara`); a connector of such a site extends the template and sets only what differs
(`id`, `label`, `url`, `tags`). Look at a connector that extends the template you need.

## Icon

The icon of a connector is the file `src/web/img/connectors/<id>`: named exactly like the ID and without an
extension (the file system of Linux is case sensitive). The user interface falls back to `img/connectors/default`.

## Your own connectors

Without touching the sources, put the module in `rakkomik.plugins` inside the user data folder (see
[data locations](../README.md#data-locations)). It is loaded before the bundled connectors.

## Testing

- `pnpm run test:e2e:sites` checks every connector listed in `src/__tests__/Connectors.e2e.mjs` against its real
  website: the manga from a link, its first or last chapter and the pages. An entry names the connector, a manga
  link, which chapter to take and what to expect (class names, IDs, titles, page count, a pattern for the links).
  It needs network access, and websites change, so expectations may need updating.
- Add an entry for the website you add. Run one site with
  `pnpm run build:web && pnpm exec playwright test --project=sites -g "Example"`.
- The browser developer tools (`F12`) show the requests of the page while you develop.
