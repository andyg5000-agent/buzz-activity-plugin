import { Controller, type Connection } from "./controller";
import { createUi } from "./ui";

declare const __ACTIVITY_DEV__: boolean;

export const inject = ["react", "pages", "relay", "navigation", "host"];

/** Dev builds report what the page would render, for machines with no screen. */
async function dumpState(ctx: any, controller: Controller): Promise<void> {
  await controller.refresh(true);
  const state = controller.snapshot();
  const process = await ctx.host.spawn("dump", { args: [] });
  await process.end(
    JSON.stringify(
      {
        pages: (() => {
          try {
            return JSON.parse(
              JSON.stringify(ctx.pages.contributions.snapshot(), (key: string, value: unknown) =>
                typeof value === "function" ? "fn" : value,
              ),
            );
          } catch (error) {
            return String((error as Error)?.message ?? error);
          }
        })(),
        activeOrigin: state.activeOrigin,
        error: state.error,
        communities: state.communities,
        paired: state.paired,
        slices: state.slices.map((slice) => ({ ...slice, items: slice.items.length })),
        items: state.items.slice(0, 25),
        total: state.items.length,
      },
      null,
      1,
    ),
  );
  await process.exited;
}

export function apply(ctx: any): void {
  const connection = (): Connection => {
    const snapshot = ctx.relay.snapshot();
    return {
      status: snapshot?.status,
      session: snapshot?.session,
      origin: snapshot?.origin,
      viewer: snapshot?.viewer,
      scope: snapshot?.scope,
      generation: snapshot?.generation,
    };
  };

  const controller = new Controller({ host: ctx.host, connection });

  ctx.effect(() => ctx.relay.subscribe(() => controller.onConnectionChanged()), "buzz-activity relay sync");

  const { Page } = createUi({
    React: ctx.react,
    controller,
    relayService: ctx.relay,
    navigation: ctx.navigation,
  });

  // "Activity" is taken by the bundled inbox page; "workspace" is the layout every
  // other primary page uses.
  ctx.pages.register({ id: "main", title: "Index", primary: true, layout: "workspace", component: Page });

  if (__ACTIVITY_DEV__) {
    setTimeout(() => void dumpState(ctx, controller).catch(() => undefined), 20000);
  }
}
