/**
 * {name} native plugin bridge
 */
 
return {
  async hello(msg) {
    return { ok: true, msg: msg || '' };
  }
};