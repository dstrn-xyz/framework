/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

class dSkeleton extends dComponent {
  static get tag() { return 'd-skeleton'; }

  static get props() {
    return {
      type: { type: 'string', default: 'text' },
      lines: { type: 'number', default: 1 },
      width: { type: 'string', default: null },
      height: { type: 'string', default: null },
      size: { type: 'string', default: null },
      gap: { type: 'string', default: '0.6em' },
      radius: { type: 'string', default: null },
    };
  }

  mount() {
    this.style.display = this.type === 'circle' ? 'inline-block' : 'block';
    if (this.width || this.size) this.style.width = this.width || this.size;
    if (this.height || this.size) this.style.height = this.height || this.size;
  }

  render() {
    const type = this.type;

    if (type === 'circle') {
      const div = document.createElement('div');
      div.className = 'd-sk d-sk-circle';
      const size = this.size || this.width || '3em';
      if (size !== '3em') {
        div.style.width = size;
        div.style.height = size;
      }
      this.setChildren(div);
    } else if (type === 'rect') {
      const div = document.createElement('div');
      div.className = 'd-sk';
      const w = this.width;
      const h = this.height || this.size || '4em';
      if (w && w !== '100%') div.style.width = w;
      div.style.height = h;
      if (this.radius) div.style.borderRadius = this.radius;
      this.setChildren(div);
    } else if (type === 'text') {
      const lines = Math.max(1, parseInt(this.lines) || 1);
      const wrap = document.createElement('div');
      wrap.className = 'd-sk-text-wrap';
      if (this.gap && this.gap !== '0.6em') wrap.style.gap = this.gap;
      if (this.width) wrap.style.width = this.width;

      for (let i = 0; i < lines; i++) {
        const line = document.createElement('div');
        line.className = 'd-sk';
        if (lines > 1 && i === lines - 1) line.style.width = '60%';
        line.style.height = this.height || '1em';
        if (this.radius) line.style.borderRadius = this.radius;
        wrap.appendChild(line);
      }
      this.setChildren(wrap);
    } else if (type === 'card') {
      const card = document.createElement('div');
      card.className = 'd-sk-card';
      if (this.width) card.style.width = this.width;
      if (this.radius) card.style.borderRadius = this.radius;

      const header = document.createElement('div');
      header.className = 'd-sk-card-header';

      const circle = document.createElement('div');
      circle.className = 'd-sk d-sk-circle';
      circle.style.width = '3em';
      circle.style.height = '3em';

      const titles = document.createElement('div');
      titles.className = 'd-sk-card-titles';

      const t1 = document.createElement('div');
      t1.className = 'd-sk';
      t1.style.width = '80%';
      t1.style.height = '1em';

      const t2 = document.createElement('div');
      t2.className = 'd-sk';
      t2.style.width = '40%';
      t2.style.height = '0.8em';

      titles.appendChild(t1);
      titles.appendChild(t2);
      header.appendChild(circle);
      header.appendChild(titles);

      const body = document.createElement('div');
      body.className = 'd-sk';
      body.style.height = '8em';

      card.appendChild(header);
      card.appendChild(body);
      this.setChildren(card);
    }
  }
}

dComponent.define(dSkeleton);