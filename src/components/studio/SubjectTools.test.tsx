/**
 * @jest-environment jsdom
 * @jest-environment-options {"url":"https://editor.example/"}
 */
import { render, renderHook, screen } from '@testing-library/react';
import SubjectTools, { useSubjectPicker } from './SubjectTools';

test('away from localhost a saved shape can be adjusted without sending pixels', async () => {
  const request = jest.fn();
  const previous = global.fetch;
  global.fetch = request;
  try {
    const { result } = renderHook(() => useSubjectPicker(new Image()));
    const fail = jest.fn();
    await result.current.find('sky', jest.fn(), fail);
    expect(fail).toHaveBeenCalledWith(expect.stringContaining('local Studio'));
    expect(request).not.toHaveBeenCalled();
    render(
      <SubjectTools
        shape={{ label: 'sky', width: 1, height: 1, alpha: 'eJz7DwABAAEA' }}
        find={jest.fn()}
        pending=""
        cancel={jest.fn()}
        tune={jest.fn()}
        remove={jest.fn()}
      />
    );
    expect(screen.getByLabelText('Subject feather')).toBeEnabled();
    expect(screen.getByLabelText('Remove subject')).toBeEnabled();
    expect(screen.queryByText('Find again')).toBeNull();
    expect(screen.queryByText('Sky')).toBeNull();
    expect(screen.queryByLabelText('Find subject')).toBeNull();
  } finally {
    global.fetch = previous;
  }
});
