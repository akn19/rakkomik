import SinMH from './templates/SinMH.mjs';

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';

/**
 * `decompressFromBase64` of lz-string (https://github.com/pieroxy/lz-string), which the website uses for the dictionary
 * of its packed script and for the hidden list of chapters.
 * @param {string} input
 * @returns {string|null} null for a broken input
 */
export function decompressFromBase64(input) {
    if (!input) {
        return '';
    }
    const values = [...input].map((character) => BASE64.indexOf(character));
    let value = values[0];
    let position = 32;
    let index = 1;
    const readBits = (count) => {
        let bits = 0;
        for (let power = 1; power !== 1 << count; power <<= 1) {
            const bit = value & position;
            position >>= 1;
            if (position === 0) {
                position = 32;
                value = values[index++];
            }
            if (bit > 0) {
                bits |= power;
            }
        }
        return bits;
    };

    const dictionary = ['0', '1', '2'];
    let enlargeIn = 4;
    let numBits = 3;
    let first;
    switch (readBits(2)) {
        case 0:
            first = String.fromCharCode(readBits(8));
            break;
        case 1:
            first = String.fromCharCode(readBits(16));
            break;
        default:
            return '';
    }
    dictionary.push(first);
    let previous = first;
    const result = [first];
    for (;;) {
        if (index > input.length) {
            return '';
        }
        let code = readBits(numBits);
        if (code === 0 || code === 1) {
            dictionary.push(String.fromCharCode(readBits(code === 0 ? 8 : 16)));
            code = dictionary.length - 1;
            enlargeIn--;
        } else if (code === 2) {
            return result.join('');
        }
        if (enlargeIn === 0) {
            enlargeIn = 1 << numBits;
            numBits++;
        }
        let entry;
        if (code < dictionary.length) {
            entry = dictionary[code];
        } else if (code === dictionary.length) {
            entry = previous + previous.charAt(0);
        } else {
            return null;
        }
        result.push(entry);
        dictionary.push(previous + entry.charAt(0));
        enlargeIn--;
        previous = entry;
        if (enlargeIn === 0) {
            enlargeIn = 1 << numBits;
            numBits++;
        }
    }
}

/**
 * The script that a script packed by Dean Edwards' packer
 * (`...}('<payload>',62,<count>,'<words>'.split('|'),0,{}))`) runs, as text: its words are numbers in base 62 that point
 * into the list of words (Keiyoushi, lib/unpacker). The quotes `\'` of the payload become `"`.
 * @param {string} script
 * @returns {string}
 */
export function unpack(script) {
    const start = script.indexOf("}('");
    const end = script.indexOf(".split('|'),0,{}))", start);
    if (start < 0 || end < 0) {
        return '';
    }
    const packed = script.slice(start + 3, end).replace(/\\'/g, '"');
    const split = packed.indexOf("',");
    const payload = packed.slice(0, split);
    const rest = packed.slice(split + 2);
    const words = rest.slice(rest.indexOf("'") + 1, rest.lastIndexOf("'")).split('|');
    const radix62 = (word) =>
        [...word].reduce((number, character) => {
            const code = character.charCodeAt(0);
            // 0-9, a-z, A-Z
            const digit = code <= 57 ? code - 48 : code >= 97 ? code - 87 : code - 29;
            return number * 62 + digit;
        }, 0);
    return payload.replace(/\w+/g, (word) => {
        const index = radix62(word);
        return index < words.length && words[index] ? words[index] : word;
    });
}

/**
 * The images of a chapter from its page (Keiyoushi, zh/manhuagui): a packed script whose words are compressed with
 * lz-string runs `SMH.imgData({...})`, which names the files, their path and the signature `sl` of their links.
 * @param {string} html
 * @returns {{ files: string[], path: string, sl: { e: string|number, m: string } }}
 */
export function imageDataOf(html) {
    const packed = /window\[".*?"\](\(.*\)\s*\{[\s\S]+\}\s*\(.*\))/.exec(html);
    if (!packed) {
        throw new Error('Failed to find the images of the chapter!');
    }
    const code = packed[1].replace(
        /['"]([0-9A-Za-z+/=]+)['"]\[['"].*?['"]\]\(['"].*?['"]\)/g,
        (_, compressed) => `'${decompressFromBase64(compressed)}'.split('|')`,
    );
    const json = /\{.*\}/.exec(unpack(code.replace(/\\'/g, '-')));
    if (!json) {
        throw new Error('Failed to read the images of the chapter!');
    }
    return JSON.parse(json[0]);
}

/*
 * ManHuaGui, as the extension of Keiyoushi (zh/manhuagui) reads it, without a window: the chapters from the page of a
 * manga (the hidden list of the works for adults is compressed in #__VIEWSTATE), the images from the packed script of a
 * chapter. The list stays off: the website bans the address of whoever asks for too many pages.
 */
export default class ManHuaGui extends SinMH {
    constructor() {
        super();
        super.id = 'manhuagui';
        super.label = '看漫画 (ManHuaGui)';
        this.tags = ['webtoon', 'chinese'];
        this.url = 'https://www.manhuagui.com';
        this.requestOptions.headers.set('x-referer', this.url + '/');
        this.requestOptions.headers.set('accept-language', 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7');
        // the host of the images (Keiyoushi)
        this.imageServer = 'https://i.hamreus.com';

        this.api = 'SMH';
        this.queryChapters = 'div.chapter-list ul li a';
        this.config = {
            throttle: {
                label: 'Page Throttle Requests [ms]',
                description:
                    'Enter the timespan in [ms] to delay consecuitive HTTP requests while downloading Pages.\nThe website may ban your IP for to many consecuitive requests.',
                input: 'numeric',
                min: 500,
                max: 10000,
                value: 2500,
            },
        };
    }

    canHandleURI(uri) {
        return /https?:\/\/(?:www\.|tw\.|m\.)?(mhgui|manhuagui).com/.test(uri.origin);
    }

    async _getMangas() {
        let msg =
            'This function was disabled to prevent of being IP banned by the website owner, please copy and paste the URL containing the chapters directly from your browser into HakuNeko.';
        throw new Error(msg);
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const dom = await this.fetchDOM(request);
        // the chapters of a work for adults are hidden: compressed in #__VIEWSTATE
        const hidden = dom.querySelector('#__VIEWSTATE');
        if (hidden) {
            const list = this.createDOM(decompressFromBase64(hidden.getAttribute('value')) || '');
            const placeholder = dom.querySelector('#erroraudit_show');
            if (placeholder) {
                placeholder.replaceWith(...(list.querySelector('body') || list).childNodes);
            }
            hidden.remove();
        }
        const chapters = [];
        for (const section of dom.querySelectorAll('[id^="chapter-list-"]')) {
            // the lists of a section in reverse order, as Keiyoushi reads them
            for (const list of [...section.querySelectorAll('ul')].reverse()) {
                for (const link of list.querySelectorAll('li > a.status0')) {
                    const span = link.querySelector('span');
                    const title =
                        link.getAttribute('title') ||
                        (span
                            ? span.firstChild && span.firstChild.textContent
                            : link.textContent) ||
                        '';
                    chapters.push({
                        id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                        title: title.trim(),
                    });
                }
            }
        }
        return chapters;
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const response = await fetch(request);
        const html = await response.text();
        if (html.includes('id="erroraudit_show"') && !/window\[".*?"\]\(/.test(html)) {
            throw new Error(
                `"${chapter.title}" is a work for adults that ${this.label} hides here.`,
            );
        }
        const data = imageDataOf(html);
        return (data.files || []).map((file) =>
            this.createConnectorURI(
                `${this.imageServer}${data.path}${file}?e=${data.sl && data.sl.e}&m=${data.sl && data.sl.m}`,
            ),
        );
    }
}
