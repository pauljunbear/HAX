import { activateKey, openRecipe, preview, visitStudio } from '../support/commands';

const press = (name: string) => cy.get('button[aria-label="' + name + '"]').click();
const strength = '.q-dial input[type="range"]';

function checkGallery() {
  cy.get('.q-picker-grid .hx-tile').should(tiles => {
    const top = tiles[0].getBoundingClientRect();
    const next = Array.from(tiles).find(t => t.getBoundingClientRect().top > top.top);
    expect(
      next?.getBoundingClientRect().top,
      'second row begins below the first caption'
    ).to.be.greaterThan(top.bottom);
  });
}

describe('Still photo editor', () => {
  it('starts with one control, replaces a layer, combines effects and keeps history in both views', () => {
    visitStudio('/');
    cy.get('input[type="range"]').should('have.length', 1);
    cy.get('.q-dial-ruler').should('be.visible');
    press('All effects');
    checkGallery();
    cy.get('input[aria-label="Search effects"]').type('Atkinson{enter}');
    cy.get('.q-effect').should('contain', 'Dithering');
    press('Choose adjustment, Strength');
    cy.contains('[role="menuitemradio"]', 'Algorithm').click();
    cy.get('.q-dial select option:selected').should('contain', 'Atkinson');
    press('Add layer');
    cy.get('input[aria-label="Search effects"]').type('Linocut{enter}');
    cy.get('.q-effect').should('contain', 'Linocut');
    cy.get('.q-layers').should('have.text', '2');
    press('More options');
    cy.contains('button', 'Full studio').click();
    cy.get('.hx-inspector .hx-layer').should('have.length', 2);
    press('Undo');
    cy.get('.hx-inspector .hx-layer').should('have.length', 1);
    cy.contains('button', 'Simple').click();
    cy.get('.q-effect').should('contain', 'Dithering');
    press('Redo');
    cy.get('.q-effect').should('contain', 'Linocut');
    cy.get(preview).should('have.attr', 'aria-busy', 'false');
  });

  it('keeps the photo and controls reachable on a phone, restores focus and reveals a zero mix', () => {
    cy.viewport(320, 568);
    visitStudio('/');
    cy.get('.q-editor').should(el => expect(el[0].scrollWidth).to.equal(el[0].clientWidth));
    press('All effects');
    checkGallery();
    activateKey('Escape');
    cy.focused().should('have.attr', 'aria-label', 'All effects');
    openRecipe({ version: 1, mix: 0, layers: [{ effectId: 'advancedDithering', opacity: 0.42 }] });
    cy.contains('button', 'Restore mix').click();
    cy.get(strength).should('have.value', '0.42');
    cy.get('.q-print:visible button').first().focus().type('{leftarrow}');
    cy.focused().should('have.attr', 'aria-pressed', 'true');
    cy.get('.q-effect').should('contain', 'Linocut');
    press('Undo');
    cy.get(strength).should('have.value', '0.42');
  });

  it('flips palettes in one tap, opens graphic mixes, locks a layer and remixes safely', () => {
    visitStudio('/');
    cy.get('input[type="range"]').should('have.length', 1);
    cy.contains('.q-pills-switch [role="tab"]', 'Palette').click();
    cy.contains('.q-pills-rail button', 'Riso Ink')
      .click()
      .should('have.attr', 'aria-pressed', 'true');
    press('More options');
    cy.contains('button', 'Graphic mixes').click();
    cy.contains('.q-picker-grid button', 'Zine riso').click();
    cy.get('.q-effect').should('contain', 'Risograph');
    cy.get('.q-layers').should('have.text', '2');
    press('Layers');
    cy.get('button[aria-label="Lock Risograph"]')
      .click()
      .should('have.attr', 'aria-pressed', 'true');
    cy.get('select[aria-label="Blend mode"]').select('multiply');
    press('Close layers');
    press('Remix');
    press('Layers');
    cy.get('button[aria-label="Unlock Risograph"]').should('have.attr', 'aria-pressed', 'true');
    press('Close layers');
    cy.get(preview).should('have.attr', 'aria-busy', 'false');
  });
});
