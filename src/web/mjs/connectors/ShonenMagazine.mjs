import ShonenMagazinePocket from './ShonenMagazinePocket.mjs';

/*
 * Weekly Shonen Magazine: its series are read on Magazine Pocket (as HaruNeko and the extension of Keiyoushi,
 * ja/magazinepocket, read them), see ShonenMagazinePocket.mjs.
 */
export default class ShonenMagazine extends ShonenMagazinePocket {
    constructor() {
        super();
        super.id = 'shonenmagazine';
        super.label = '週刊少年マガジ (Weekly Shonen Magazine)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://pocket.shonenmagazine.com';
    }
}
