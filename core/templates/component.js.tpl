class {name} extends dComponent {
  static tag = "{tagName}"
  static form = false
  static props = {}

  template() {
    return `<div>new component</div>`;
  }

  mount() {
    this.effect(() => {
      // auto tracks dependencies
    });
  }

  render() {
    // surgical dom updates
  }
}

dComponent.define({name});