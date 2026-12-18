import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AppleControlsPanel from './AppleControlsPanel';

const open = { isCollapsed: false, onToggle: jest.fn() };
const tab = (name: string) => screen.getByRole('tab', { name });

it('distinguishes a collapsed panel, a missing photo and a photo with no effects', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<AppleControlsPanel {...open} isCollapsed />);
  expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  rerender(<AppleControlsPanel {...open} />);
  expect(screen.getByText('Upload an image to start')).toBeInTheDocument();
  await user.click(tab('Order'));
  expect(await screen.findByText('Upload an image to manage layers')).toBeInTheDocument();
  rerender(<AppleControlsPanel {...open} hasImage />);
  expect(screen.getByText('No effect layers yet')).toBeInTheDocument();
  expect(screen.queryByText('Upload an image to manage layers')).not.toBeInTheDocument();
});

it('keeps the newest estimates when quality changes before the first JPEG estimate arrives', async () => {
  const user = userEvent.setup();
  let finishOld!: (bytes: number) => void;
  const slow = new Promise<number>(resolve => {
    finishOld = resolve;
  });
  const estimate = async (format: 'png' | 'jpeg', quality?: number) => {
    if (format === 'png') return 3 * 1024 * 1024;
    return quality === 95 ? slow : 12 * 1024;
  };
  const save = jest.fn();
  render(<AppleControlsPanel {...open} hasImage onEstimateFileSize={estimate} onExport={save} />);
  await user.click(tab('Export'));
  const quality = await screen.findByRole('slider');
  fireEvent.keyDown(quality, { key: 'ArrowLeft' });
  expect(await screen.findByText('12.0 KB')).toBeInTheDocument();
  expect(screen.getByText('3.00 MB')).toBeInTheDocument();
  await act(async () => finishOld(900));
  expect(screen.queryByText('900 B')).not.toBeInTheDocument();
  expect(screen.getByText('12.0 KB')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Export JPEG' }));
  expect(save).toHaveBeenCalledWith('JPG', 90);
  expect(screen.getByRole('button', { name: /GIF/ })).toBeDisabled();
});

it('reports a zero estimate and a sub-kilobyte file without rounding either into KB', async () => {
  render(
    <AppleControlsPanel
      {...open}
      hasImage
      onEstimateFileSize={async format => (format === 'png' ? 0 : 879)}
    />
  );
  await userEvent.click(tab('Export'));
  expect(await screen.findByText('879 B')).toBeInTheDocument();
  expect(screen.getByText('0 B')).toBeInTheDocument();
});

it('can reveal or remove an unavailable layer and forbids reordering a read-only stack', async () => {
  const user = userEvent.setup();
  const reveal = jest.fn();
  const remove = jest.fn();
  const layer = {
    id: 'first',
    effectId: 'retired-filter',
    settings: {},
    visible: false,
    locked: true,
  };
  render(
    <AppleControlsPanel
      {...open}
      hasImage
      effectLayers={[layer]}
      onToggleLayerVisibility={reveal}
      onRemoveEffect={remove}
    />
  );
  expect(screen.getByText('retired-filter')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Unlock effect' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Show effect' }));
  expect(reveal).toHaveBeenCalledWith('first');
  await user.click(tab('Order'));
  const unknown = await screen.findByText('Unknown Effect');
  expect(unknown.closest('[draggable="true"]')).toBeNull();
  await user.click(screen.getByTitle('Show'));
  expect(reveal).toHaveBeenCalledTimes(2);
  await user.click(screen.getByTitle('Remove'));
  expect(remove).toHaveBeenCalledWith('first');
});

it('does not move layers on a canceled drag, an external drop, or a drop in the original position', async () => {
  const order = jest.fn();
  const layers = ['brightness', 'contrast'].map(effectId => ({
    id: effectId,
    effectId,
    settings: {},
    visible: true,
  }));
  const { container } = render(
    <AppleControlsPanel {...open} hasImage effectLayers={layers} onReorderLayers={order} />
  );
  await userEvent.click(tab('Order'));
  await screen.findByText('Drag to reorder the render stack');
  const [first, second] = container.querySelectorAll('[draggable=true]');
  const event = { dataTransfer: { setData: jest.fn() } };
  fireEvent.drop(second, event);
  fireEvent.dragStart(first, event);
  fireEvent.dragOver(second, event);
  fireEvent.dragOver(second, event);
  fireEvent.dragLeave(second, event);
  fireEvent.dragEnd(first, event);
  fireEvent.drop(second, event);
  fireEvent.dragStart(first, event);
  fireEvent.dragOver(first, event);
  fireEvent.drop(first, event);
  expect(order).not.toHaveBeenCalled();
  fireEvent.dragStart(second, event);
  fireEvent.dragOver(first, event);
  fireEvent.drop(first, event);
  expect(order).toHaveBeenCalledTimes(1);
  expect(order).toHaveBeenCalledWith(1, 0);
});
