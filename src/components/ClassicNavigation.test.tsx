import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AppleStyleLayout from './AppleStyleLayout';

function mountClassic() {
  const upload = jest.fn();
  const changeSetting = jest.fn();
  const changeOpacity = jest.fn();
  const { container } = render(
    <AppleStyleLayout
      selectedImage="photo.png"
      onImageUpload={upload}
      onImageSelect={jest.fn()}
      onLayerSettingChange={changeSetting}
      onLayerOpacityChange={changeOpacity}
      effectLayers={[{ id: 'test', effectId: 'brightness', settings: { value: 0 }, visible: true }]}
    >
      <div>Photo</div>
    </AppleStyleLayout>
  );
  return {
    upload,
    changeSetting,
    changeOpacity,
    file: container.querySelector<HTMLInputElement>('input[type="file"]')!,
  };
}

it('edits settings and opacity and resets the active layer from the mobile drawer', async () => {
  const { changeSetting, changeOpacity } = mountClassic();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Open Controls' }));
  const sliders = screen.getAllByRole('slider');
  fireEvent.keyDown(sliders.at(-2)!, { key: 'ArrowRight' });
  fireEvent.keyDown(sliders.at(-1)!, { key: 'ArrowLeft' });
  expect(changeSetting).toHaveBeenCalledWith('test', 'value', expect.any(Number));
  expect(changeOpacity).toHaveBeenCalledWith('test', 0.99);
  await user.click(screen.getAllByRole('button', { name: 'Reset values' }).at(-1)!);
  expect(changeSetting).toHaveBeenLastCalledWith('test', 'value', 0);
});

it('keeps the current controls tab when the new photo picker is canceled', async () => {
  const user = userEvent.setup();
  const { file } = mountClassic();
  const picker = jest.spyOn(file, 'click').mockImplementation(() => {});
  const order = screen.getByRole('tab', { name: 'Order' });
  await user.click(order);
  expect(screen.getAllByRole('tab')).toHaveLength(3);
  await user.click(screen.getByRole('button', { name: 'Open another image' }));
  expect(picker).toHaveBeenCalledTimes(1);
  expect(order).toHaveAttribute('aria-selected', 'true');
});

it('names the header image button even with its text hidden and allows reloading the same file', async () => {
  const user = userEvent.setup();
  const { upload, file } = mountClassic();
  const header = within(screen.getByRole('banner'));
  const button = header.getByRole('button', { name: 'New image' });
  expect(button).toHaveAttribute('aria-label', 'New image');
  const photo = new File(['fixture'], 'photo.png', { type: 'image/png' });
  await user.upload(file, photo);
  await user.upload(file, photo);
  expect(upload).toHaveBeenCalledTimes(2);
});
