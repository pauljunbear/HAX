import { printRecipe } from '@/lib/printRoom';
import { PrintPreview } from './printPreview';
import { Session } from './surface';

test('a drag replaces waiting renders, retains only finished frames and closes cleanly', async () => {
  const frame = { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) } as ImageData;
  const session = new Session(frame);
  const release: (() => void)[] = [];
  const run = jest.spyOn(session, 'render').mockImplementation(async () => {
    await new Promise<void>(go => release.push(go));
    return { data: frame.data, recomputed: 1, path: 'CPU' };
  });
  const queue = new PrintPreview(session);
  const first = jest.fn(),
    last = jest.fn(),
    fail = jest.fn();
  const turn = () => new Promise<void>(resolve => setTimeout(resolve, 0));
  for (let i = 0; i < 30; i++) queue.request(printRecipe('citron', { first: i }), first, fail);
  const chosen = printRecipe('flame');
  queue.request(chosen, last, fail);
  expect(run).toHaveBeenCalledTimes(1);
  release.shift()!();
  await turn();
  expect(first).not.toHaveBeenCalled();
  expect(run).toHaveBeenLastCalledWith(chosen.layers);
  release.shift()!();
  await turn();
  expect(last).toHaveBeenCalledTimes(1);
  queue.request(printRecipe('flame'), last, fail);
  expect(last).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenCalledTimes(2);
  queue.request(printRecipe('cherry'), first, fail);
  queue.close();
  release.shift()!();
  await turn();
  expect(first).not.toHaveBeenCalled();
  expect(fail).not.toHaveBeenCalled();
});
