'use client';

import React, { useEffect, useState, type ComponentType } from 'react';

// Pontus "Load on Intent": every heavy modal and secondary studio code-splits
// its JS AND CSS into an on-demand webpack chunk. Hovering, focusing, or
// touching a button warms the module so clicking renders synchronously on frame 0
// with zero Suspense fallback flash.

type RenderComponent<P> = (props: P) => React.ReactNode;

interface LazyDialogHandle<P> {
  Component: ComponentType<P>;
  warm: () => Promise<void>;
}

function createLazyDialog<P extends object>(
  loader: () => Promise<RenderComponent<P>>
): LazyDialogHandle<P> {
  let resolved: RenderComponent<P> | null = null;
  let inflight: Promise<RenderComponent<P>> | null = null;

  const ensure = (): Promise<RenderComponent<P>> => {
    if (resolved) return Promise.resolve(resolved);
    if (!inflight) {
      inflight = loader()
        .then(comp => {
          resolved = comp;
          return comp;
        })
        .catch(err => {
          inflight = null;
          throw err;
        });
    }
    return inflight;
  };

  const Component: ComponentType<P> = props => {
    const [Comp, setComp] = useState<RenderComponent<P> | null>(() => resolved);

    useEffect(() => {
      if (Comp) return;
      let active = true;
      void ensure()
        .then(loaded => {
          if (active) setComp(() => loaded);
        })
        .catch(() => {
          // Chunk load failure leaves dialog safely unmounted without crashing Studio.
        });
      return () => {
        active = false;
      };
    }, [Comp]);

    return Comp ? React.createElement(Comp, props) : null;
  };

  const warm = () =>
    ensure().then(
      () => undefined,
      () => undefined
    );

  return { Component, warm };
}

const directionsWall = createLazyDialog(async () => {
  const [m] = await Promise.all([
    import('./DirectionsWall'),
    import('../../styles/directions-wall.css'),
  ]);
  return m.DirectionsWall;
});

const referenceMatch = createLazyDialog(async () => {
  const m = await import('./ReferenceMatchDialog');
  return m.ReferenceMatchDialog;
});

const batchShoot = createLazyDialog(async () => {
  const m = await import('./BatchShootDialog');
  return m.BatchShootDialog;
});

const mockupStage = createLazyDialog(async () => {
  const m = await import('./MockupStageModal');
  return m.default;
});

const brushDialog = createLazyDialog(async () => {
  const [m] = await Promise.all([
    import('./BrushDialog'),
    import('../../styles/mask.css'),
    import('../../styles/subject.css'),
    import('../../styles/spatial.css'),
  ]);
  return m.default;
});

const maskMotionDialog = createLazyDialog(async () => {
  const [m] = await Promise.all([
    import('./MaskMotionDialog'),
    import('../../styles/mask.css'),
    import('../../styles/mask-motion.css'),
  ]);
  return m.default;
});

const printRoom = createLazyDialog(async () => {
  const [m] = await Promise.all([
    import('./PrintRoom'),
    import('../../styles/print-room.css'),
    import('../../styles/print-pair.css'),
    import('../../styles/development.css'),
  ]);
  return m.default;
});

const stockLibrary = createLazyDialog(async () => {
  const [m] = await Promise.all([
    import('./StockLibrary'),
    import('../../styles/stocks.css'),
    import('../../styles/taste.css'),
    import('../../styles/print-fitting.css'),
    import('../../styles/stock-collection.css'),
    import('../../styles/print-pair.css'),
    import('../../styles/development.css'),
  ]);
  return m.default;
});

const contactSheet = createLazyDialog(async () => {
  const [m] = await Promise.all([import('./ContactSheet'), import('../../styles/shoot.css')]);
  return m.default;
});

const recipeExplorer = createLazyDialog(async () => {
  const [m] = await Promise.all([
    import('./RecipeExplorer'),
    import('../../styles/recipeExplorer.css'),
  ]);
  return m.default;
});

const textureLab = createLazyDialog(async () => {
  const [m] = await Promise.all([import('./TextureLab'), import('../../styles/press.css')]);
  return m.default;
});

const timelineDialog = createLazyDialog(async () => {
  const [m] = await Promise.all([import('./TimelineDialog'), import('../../styles/timeline.css')]);
  return m.default;
});

const transitionDialog = createLazyDialog(async () => (await import('./TransitionDialog')).default);
const inspectDialog = createLazyDialog(async () => (await import('./InspectDialog')).default);
const myLooks = createLazyDialog(async () => (await import('./MyLooks')).default);
const fullStudioWorkspace = createLazyDialog(
  async () => (await import('./FullStudioWorkspace')).default
);

export const LazyDirectionsWall = directionsWall.Component;
export const LazyReferenceMatchDialog = referenceMatch.Component;
export const LazyBatchShootDialog = batchShoot.Component;
export const LazyMockupStageModal = mockupStage.Component;
export const LazyBrushDialog = brushDialog.Component;
export const LazyMaskMotionDialog = maskMotionDialog.Component;
export const LazyPrintRoom = printRoom.Component;
export const LazyStockLibrary = stockLibrary.Component;
export const LazyContactSheet = contactSheet.Component;
export const LazyRecipeExplorer = recipeExplorer.Component;
export const LazyTextureLab = textureLab.Component;
export const LazyTimelineDialog = timelineDialog.Component;
export const LazyTransitionDialog = transitionDialog.Component;
export const LazyInspectDialog = inspectDialog.Component;
export const LazyMyLooks = myLooks.Component;
export const LazyFullStudioWorkspace = fullStudioWorkspace.Component;

export const warmDirectionsWall = () => void directionsWall.warm();
export const warmReferenceMatch = () => void referenceMatch.warm();
export const warmBatchShoot = () => void batchShoot.warm();
export const warmMockupStage = () => void mockupStage.warm();
export const warmBrushDialog = () => void brushDialog.warm();
export const warmPrintRoom = () => void printRoom.warm();
export const warmStockLibrary = () => void stockLibrary.warm();
export const warmContactSheet = () => void contactSheet.warm();
export const warmRecipeExplorer = () => void recipeExplorer.warm();
export const warmTextureLab = () => void textureLab.warm();
export const warmTimelineDialog = () => void timelineDialog.warm();
export const warmTransitionDialog = () => void transitionDialog.warm();
export const warmInspectDialog = () => void inspectDialog.warm();
export const warmMyLooks = () => void myLooks.warm();
export const warmFullStudioWorkspace = () => void fullStudioWorkspace.warm();
export const warmQuickSubject = () => void import('@/lib/effects/quickSubject');

export async function warmAllStudioDialogs(): Promise<void> {
  await Promise.all([
    fullStudioWorkspace.warm(),
    directionsWall.warm(),
    referenceMatch.warm(),
    batchShoot.warm(),
    mockupStage.warm(),
    brushDialog.warm(),
    maskMotionDialog.warm(),
    printRoom.warm(),
    stockLibrary.warm(),
    contactSheet.warm(),
    recipeExplorer.warm(),
    textureLab.warm(),
    timelineDialog.warm(),
    transitionDialog.warm(),
    inspectDialog.warm(),
    myLooks.warm(),
  ]);
}
