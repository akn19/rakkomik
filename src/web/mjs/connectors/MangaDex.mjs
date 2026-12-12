import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class MangaDex extends Connector {
    constructor() {
        super();
        super.id = 'mangadex';
        super.label = 'MangaDex';
        this.tags = ['manga', 'high-quality', 'multi-lingual'];
        this.url = 'https://mangadex.org';
        this.api = 'https://api.mangadex.org';
        this.requestOptions.headers.set('x-referer', this.url);
        // The API (and uploads.mangadex.org) sends whatever says it is a browser to a bot challenge, and asks the clients
        // that are none to say so: the application names itself, as the extension of Keiyoushi does
        this.requestOptions.headers.set('x-user-agent', 'RakKomik (MangaDex connector)');
        this.config = {
            throttleRequests: {
                label: 'Throttle API Requests [ms]',
                description:
                    'Enter the timespan in [ms] to delay consecuitive requests to the api.',
                input: 'numeric',
                min: 100,
                max: 10000,
                value: 2000,
            },
            throttle: {
                label: 'Throttle Image Requests [ms]',
                description:
                    'Enter the timespan in [ms] to delay consecuitive HTTP requests.\nThe website may block images for to many consecuitive requests.',
                input: 'numeric',
                min: 50,
                max: 5000,
                value: 500,
            },
        };
        this.licensedChapterGroups = [
            '4f1de6a2-f0c5-4ac5-bce5-02c7dbb67deb', // MangaPlus
            '8d8ecf83-8d42-4f8c-add8-60963f9f28d9', // Comikey
        ];
        // the server of the images that is asked when the node of MangaDex@Home of the chapter does not answer
        this.serverNetwork = ['https://uploads.mangadex.org/data/'];
    }

    // nothing to prepare: the API needs no cookies, and the website only shows the bot challenge to the application
    async _initializeConnector() {}

    canHandleURI(uri) {
        // See: https://www.reddit.com/r/mangadex/comments/nn584s/list_of_appssites_that_currently_use_the_mangadex/
        return [
            /https?:\/\/mangadex\.org\/title\//,
            /https?:\/\/mangastack\.cf\/manga\//,
            /https?:\/\/manga\.ayaya\.red\/manga\//,
            /https?:\/\/(www\.)?chibiview\.app\/manga\//,
            /https?:\/\/cubari\.moe\/read\/mangadex\//,
        ].some((regex) => regex.test(uri.href));
    }

    async _getMangaFromURI(uri) {
        // NOTE: The MangaDex website is still down, but there are some provisional frontends which can be used for search, copy & paste
        const regexGUID = /[a-fA-F0-9]{8}-([a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}/;
        const id = (uri.pathname.match(regexGUID) || uri.hash.match(regexGUID))[0].toLowerCase();
        const request = new Request(new URL('/manga/' + id, this.api), this.requestOptions);
        const { data } = await this.fetchJSON(request);
        return new Manga(
            this,
            id,
            data.attributes.title.en || Object.values(data.attributes.title).shift(),
        );
    }

    async _getMangas() {
        return (await this.fetchJSON('https://websites.hakuneko.download/mangadex.json')).map(
            (manga) => {
                return {
                    id: manga.id,
                    title: manga.title,
                };
            },
        );
    }

    async _getChapters(manga) {
        const chapterList = [];
        // a page may lose all of its chapters to the licensed groups: the total of the API tells whether more follow
        for (let page = 0, more = true; more; page++) {
            const result = await this._getChaptersFromPage(manga, page);
            chapterList.push(...result.chapters);
            more = result.more;
        }
        return chapterList.reverse();
    }

    async _getChaptersFromPage(manga, page) {
        await this.wait(this.config.throttleRequests.value);
        const uri = new URL('/chapter', this.api);
        uri.searchParams.set('limit', 100);
        uri.searchParams.set('offset', 100 * page);
        uri.searchParams.append('contentRating[]', 'safe');
        uri.searchParams.append('contentRating[]', 'suggestive');
        uri.searchParams.append('contentRating[]', 'erotica');
        uri.searchParams.append('contentRating[]', 'pornographic');
        uri.searchParams.set('manga', manga.id);
        // a chapter that is only a link to another website (MangaPlus, ...) has no pages on MangaDex
        uri.searchParams.set('includeExternalUrl', 0);
        // nor do the chapters that are published later, or were taken down (Keiyoushi asks the same)
        uri.searchParams.set('includeFuturePublishAt', 0);
        uri.searchParams.set('includeUnavailable', 0);
        const request = new Request(uri, this.requestOptions);
        const { data, total } = await this.fetchJSON(request, 3);
        const groupMap = await this._getScanlationGroups(data);
        const more = !!data && data.length > 0 && 100 * page + data.length < (total || 0);
        const chapters = !data
            ? []
            : data
                  .map((result) => {
                      let title = '';
                      if (result.attributes.volume) {
                          title += 'Vol.' + this._padNum(result.attributes.volume, 2);
                      }
                      if (result.attributes.chapter) {
                          title += ' Ch.' + this._padNum(result.attributes.chapter, 4);
                      }
                      if (result.attributes.title) {
                          title += (title ? ' - ' : '') + result.attributes.title;
                      }
                      if (result.attributes.translatedLanguage) {
                          title += ' (' + result.attributes.translatedLanguage + ')';
                      }
                      const groups = result.relationships.filter(
                          (r) => r.type === 'scanlation_group',
                      );
                      if (groups.length > 0) {
                          title +=
                              ' [' + groups.map((group) => groupMap[group.id]).join(', ') + ']';
                      }
                      // is any group for this chapter not in the list of licensed groups?
                      if (
                          groups.length === 0 ||
                          groups.some((group) => !this.licensedChapterGroups.includes(group.id))
                      ) {
                          return {
                              id: result.id,
                              title: title.trim(),
                              language: result.attributes.translatedLanguage,
                          };
                      } else {
                          return false;
                      }
                  })
                  .filter((chapter) => chapter);
        return { chapters, more };
    }

    async _getPages(chapter) {
        const uri = new URL('/at-home/server/' + chapter.id, this.api);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchJSON(request, 3);
        return data.chapter.data.map((file) =>
            this.createConnectorURI({
                networkNode: data.baseUrl + '/data/', // e.g. 'https://foo.bar.mangadex.network:44300/token/data/'
                hash: data.chapter.hash, // e.g. '1c41e55e32b21321ff11907469e5c323'
                file: file, // e.g. 'x1-216a1435.png'
            }),
        );
    }

    async _handleConnectorURI(payload) {
        // the node of MangaDex@Home that the API named for the chapter first, the server of MangaDex after it
        const servers = [payload.networkNode, ...this.serverNetwork];
        for (let node of servers) {
            try {
                const uri = new URL(node + payload.hash + '/' + payload.file);
                const request = new Request(uri, this.requestOptions);
                const response = await fetch(request);
                // a page of a bot challenge is no image, even with the status 200
                const type = response.headers.get('content-type') || '';
                if (response.ok && response.status === 200 && type.startsWith('image/')) {
                    const data = await response.blob();
                    if (
                        response.headers.get('content-length') == data.size ||
                        (await createImageBitmap(data))
                    ) {
                        return this._blobToBuffer(data);
                    }
                }
            } catch (error) {
                // a node that cannot be reached: the next one is asked
                console.warn(`${this.label}: ${node} did not hand out the page`, error);
            }
        }
        throw new Error(
            'Failed to download image file from MangaDex@Home network!\n' + payload.networkNode,
        );
    }

    async _getScanlationGroups(chapters) {
        const groupList = {};
        let groupIDs = !chapters
            ? {}
            : chapters.reduce((accumulator, chapter) => {
                  const ids = chapter.relationships
                      .filter((r) => r.type === 'scanlation_group')
                      .map((g) => g.id);
                  return accumulator.concat(ids);
              }, []);
        groupIDs = Array.from(new Set(groupIDs));
        if (groupIDs.length > 0) {
            await this.wait(this.config.throttleRequests.value);
            const uri = new URL('/group', this.api);
            uri.search = new URLSearchParams([
                ['limit', 100],
                ...groupIDs.map((id) => ['ids[]', id]),
            ]).toString();
            const request = new Request(uri, this.requestOptions);
            const { data } = await this.fetchJSON(request, 3);
            data.forEach((result) => (groupList[result.id] = result.attributes.name || 'unknown'));
        }
        return groupList;
    }

    _padNum(number, places) {
        /*
         * '17'
         * '17.5'
         * '17-17.5'
         * '17 - 17.5'
         * '17-123456789'
         */
        let range = number.split('-');
        range = range.map((chapter) => {
            chapter = chapter.trim();
            let digits = chapter.split('.')[0].length;
            return '0'.repeat(Math.max(0, places - digits)) + chapter;
        });
        return range.join('-');
    }
}
