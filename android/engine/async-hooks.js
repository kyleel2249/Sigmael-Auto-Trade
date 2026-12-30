// One plan runs at a time on the phone, so a single slot replaces AsyncLocalStorage.
export class AsyncLocalStorage {
  #store;
  getStore() { return this.#store; }
  async run(store, fn) {
    const previous = this.#store;
    this.#store = store;
    try { return await fn(); } finally { this.#store = previous; }
  }
}
