/** Types the bindings and default export the tests reach through cloudflare:workers. */
declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import("../index.js");
  }
  interface Env {
    ROOMS: DurableObjectNamespace<import("../index.js").RoomObject>;
  }
}
