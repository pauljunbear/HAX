import { activateKey, openRecipe, visitStudio } from '../support/commands';
import { strFromU8, unzipSync } from 'fflate';

const lab = '.hx-press';
const transport = '[aria-label="Play texture"]';
const phase = '[aria-label="Texture phase"]';
const ready = () => cy.get(transport, { timeout: 20000 }).should('be.enabled');

function arrow(key: 'ArrowLeft' | 'ArrowRight') {
  cy.then(() =>
    Cypress.automation('remote:debugger:protocol', {
      command: 'Input.dispatchKeyEvent',
      params: {
        type: 'keyDown',
        key,
        code: key,
        windowsVirtualKeyCode: key === 'ArrowRight' ? 39 : 37,
      },
    })
  );
}

describe('Texture lab', () => {
  it('uses the same editable print for reverse scrubbing, Origami and the final still', () => {
    visitStudio();
    cy.contains('button', 'Texture lab').click();
    cy.get('.hx-press-grid button').should('have.length', 6);
    cy.contains(lab + ' button', 'Ripple').click();
    cy.contains(lab + ' button', 'Keep color').should('have.attr', 'aria-pressed', 'true');
    ready();
    const canvas = () =>
      cy.get<HTMLCanvasElement>('[aria-label="Texture preview"][aria-busy=false]');
    let middle = '';
    canvas().then(([el]) => {
      middle = el.toDataURL();
    });
    cy.get(phase).focus();
    arrow('ArrowRight');
    cy.get(phase).should('have.value', '55');
    canvas().should(([el]) => expect(el.toDataURL()).not.to.equal(middle));
    arrow('ArrowLeft');
    cy.get(phase).should('have.value', '50');
    canvas().should(([el]) => expect(el.toDataURL()).to.equal(middle));
    cy.get('[aria-label="Motion format"]').select('zip');
    cy.get('[aria-label="Download motion"]').click();
    cy.readFile(Cypress.config('downloadsFolder') + '/imhax-ripple.zip', null, {
      timeout: 30000,
    }).then(bytes => {
      const files = unzipSync(new Uint8Array(bytes));
      expect(files['Press.png']).to.have.length.above(1000);
      expect(strFromU8(files['Press.js'])).to.include('Progress');
      expect(Object.keys(files).filter(name => name.endsWith('.json'))).to.have.length(21);
      const recipe = JSON.parse(strFromU8(files['Recipes/050.json']));
      expect(recipe.layers.at(-1).settings).to.include({ style: 3, phase: 50, keepColor: 1 });
    });
    cy.contains(lab + ' button', 'Apply texture').click();
    cy.get('.hx-lab-open').should('be.focused').click();
    cy.contains(lab + ' button', 'Ripple').should('have.attr', 'aria-pressed', 'true');
    cy.contains(lab + ' button', 'Update texture').should('be.enabled');
    activateKey('Escape');
    cy.get('.hx-lab-open').should('be.focused');
    cy.get('[aria-label="Undo"]').click();
    cy.contains('.hx-layer', 'Press Screen').should('not.exist');
  });

  it('keeps exact imported values and moves to the next stop in the requested direction', () => {
    visitStudio();
    openRecipe({ version: 1, layers: [{ effectId: 'pressScreen', settings: { phase: 21 } }] });
    cy.contains('.hx-layer', 'Press Screen').should('exist');
    cy.get('.hx-lab-open').click();
    ready();
    cy.get(phase).should('have.value', '21').focus();
    arrow('ArrowRight');
    cy.get(phase).should('have.value', '25');
    cy.contains(lab + ' button', 'Update texture').click();
    cy.get('.hx-layer').should('have.length', 1);
    cy.get('.hx-lab-open').click();
    cy.get(phase).should('have.value', '25');
  });
});
