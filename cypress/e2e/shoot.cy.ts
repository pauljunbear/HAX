import { strFromU8, unzipSync } from 'fflate';
import { activateKey, visitStudio } from '../support/commands';

describe('A look across a shoot', () => {
  it('recalls a named recipe after reload and restores keyboard focus', () => {
    visitStudio();
    cy.get('[aria-label="Portra Soft"]').click();
    cy.get('[aria-label="Save to My looks"]').click();
    cy.get('[aria-label="Look name"]').clear().type('Soft light{enter}');
    cy.get('[title="Apply Soft light"]').should('be.visible');
    cy.get('[aria-label="Close my looks"]').click();
    cy.get('[aria-label="Save to My looks"]').should('be.focused');
    cy.get('.hx-title h2').should('have.text', 'Soft light');
    cy.reload();
    cy.contains('nav button', 'My looks').click();
    cy.get('button[aria-label="Soft light"]').click();
    cy.get('.hx-title h2').should('have.text', 'Soft light');
    cy.get('button[aria-label="Undo"]').click();
    cy.get('.hx-title h2').should('have.text', 'Kodachrome Summer');
  });
  it('skips unreadable frames, keeps individual edits and exports only the selection', () => {
    visitStudio();
    cy.document().then(doc => {
      const tile = doc.createElement('canvas');
      tile.width = 48;
      tile.height = 32;
      const ctx = tile.getContext('2d')!;
      ctx.fillStyle = '#bd4625';
      ctx.fillRect(0, 0, 48, 32);
      const photo = {
        contents: Cypress.Buffer.from(tile.toDataURL().split(',')[1], 'base64'),
        fileName: 'city.png',
        mimeType: 'image/png',
      };
      cy.get('[data-testid=file-input]').selectFile(
        [photo, { ...photo, contents: Cypress.Buffer.from('broken') }, photo],
        { force: true }
      );
    });
    cy.get('.hx-sheet-grid[aria-busy=false]').should('be.visible');
    cy.contains('button', 'Export ZIP').should('be.disabled');
    cy.contains('button', 'Originals').click();
    cy.get('[aria-label="Inspect frame 1"]').click();
    cy.get('[aria-label="Next frame"]').click();
    cy.get('.hx-detail-view [aria-label="Mix for frame 3"]').should('be.visible').focus();
    cy.then(() =>
      Cypress.automation('remote:debugger:protocol', {
        command: 'Input.dispatchKeyEvent',
        params: { type: 'keyDown', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
      })
    );
    cy.get('.hx-detail-view [aria-label="Mix for frame 3"]').should('have.value', '0');
    activateKey('Escape');
    cy.get('[aria-label="Inspect frame 3"]').should('be.focused');
    cy.contains('button', 'Originals').should('have.attr', 'aria-pressed', 'false');
    cy.get('[aria-label="Include frame 2"]').click();
    cy.get('[aria-label="Sheet format"]').select('png');
    cy.contains('button', 'Export ZIP').click();
    cy.readFile(Cypress.config('downloadsFolder') + '/imhax-photos.zip', null).then(bytes => {
      const files = unzipSync(new Uint8Array(bytes));
      expect(Object.keys(files)).to.deep.equal([
        '01-city.png',
        '01-city.json',
        '03-city.png',
        '03-city.json',
      ]);
      expect(JSON.parse(strFromU8(files['01-city.json'])).mix).to.equal(1);
      expect(JSON.parse(strFromU8(files['03-city.json'])).mix).to.equal(0);
    });
  });
});
