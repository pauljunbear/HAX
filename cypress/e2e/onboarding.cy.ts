import { unzipSync, strFromU8 } from 'fflate';
import { openRecipe, preview, visitStudio } from '../support/commands';

function referencePhoto() {
  cy.document().then(doc => {
    const canvas = doc.createElement('canvas');
    canvas.width = 64;
    canvas.height = 48;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#243870';
    context.fillRect(0, 0, 64, 48);
    cy.get('[data-testid="file-input"]').selectFile(
      {
        contents: Cypress.Buffer.from(canvas.toDataURL().split(',')[1], 'base64'),
        fileName: 'reference.png',
        mimeType: 'image/png',
      },
      { force: true }
    );
  });
  cy.contains('header', 'reference.png').should('be.visible');
  cy.get('h2').should('have.text', 'Original');
  assertPixel([36, 56, 112, 255]);
}

function assertPixel(expected: number[], selector = preview) {
  cy.get<HTMLCanvasElement>(selector).should($canvas => {
    const canvas = $canvas[0];
    expect(canvas.width).to.equal(64);
    expect(canvas.height).to.equal(48);
    const pixel = canvas.getContext('2d')!.getImageData(10, 10, 1, 1).data;
    expect(Array.from(pixel)).to.deep.equal(expected);
  });
}

describe('Getting started in Studio', () => {
  it('starts with a working sample and supports another look, split comparison and undo', () => {
    visitStudio();
    cy.get('h2').should('have.text', 'Kodachrome Summer');
    cy.get('button[aria-label="Portra Soft"]').click();
    cy.get('h2').should('have.text', 'Portra Soft');
    cy.contains('button', 'Split').click();
    cy.get('[aria-label="Original photo"]').should('be.visible');
    cy.get('input[aria-label="Split position"]').should('have.value', '50');
    cy.contains('button', 'Split').click();
    cy.get('[aria-label="Original photo"]').should('not.exist');
    cy.get('[aria-label="Undo"]').click();
    cy.get('h2').should('have.text', 'Kodachrome Summer');
    cy.get('[aria-label="Redo"]').click();
    cy.get('h2').should('have.text', 'Portra Soft');
  });

  it('opens a photo, finds a filter and preserves exact pixels through hide and undo', () => {
    visitStudio('/studio');
    referencePhoto();
    cy.contains('nav button', 'Effects').click();
    cy.get('[aria-label="Search Effects"]').type('Invert');
    cy.get('button[aria-label="Invert"]').click();
    assertPixel([219, 199, 143, 255]);
    cy.contains('button', 'Split').click();
    assertPixel([36, 56, 112, 255], 'canvas[aria-label="Original photo"]');
    cy.contains('button', 'Split').click();
    cy.get('button[aria-label="Hide Invert"]').click();
    assertPixel([36, 56, 112, 255]);
    cy.get('[aria-label="Undo"]').click();
    assertPixel([219, 199, 143, 255]);
  });

  it('round-trips the editable recipe and rejects invalid input without changing the photo', () => {
    visitStudio();
    referencePhoto();
    openRecipe({ version: 1, layers: [{ effectId: 'invert' }], mix: 0.25 });
    assertPixel([82, 92, 120, 255]);
    cy.get('[data-testid="export-button"]').click();
    cy.contains('button', 'Editable recipe').click();
    const file = `${Cypress.config('downloadsFolder')}/imhax-recipe.json`;
    cy.readFile(file).should('deep.equal', {
      version: 1,
      layers: [{ effectId: 'invert', settings: {}, opacity: 1, visible: true, locked: false }],
      mix: 0.25,
    });
    cy.contains('button', 'Clear all').click();
    assertPixel([36, 56, 112, 255]);
    cy.get('[data-testid="file-input"]').selectFile(file, { force: true });
    assertPixel([82, 92, 120, 255]);
    openRecipe({ version: 1, layers: [{ effectId: 'missing' }] });
    cy.get('[role="alert"]').should('contain.text', 'Unknown effect');
    assertPixel([82, 92, 120, 255]);
  });

  it('resets a preset alone and preserves the other control values', () => {
    visitStudio();
    openRecipe({
      version: 1,
      layers: [{ effectId: 'unifiedVintage', settings: { preset: 2, intensity: 0.4 } }],
    });
    const style = 'select[aria-label="Style menu"]';
    cy.get(style).should('have.value', '2');
    cy.get('button[aria-label="Reset Style to Sepia"]').click();
    cy.get(style).should('have.value', '0');
    cy.focused().should('have.attr', 'aria-valuetext', 'Sepia');
    cy.get('input[aria-valuetext="0.4"]').should('have.value', '0.4');
    cy.get('[aria-label="Undo"]').click();
    cy.get(style).should('have.value', '2');
  });

  it('pins a custom layer, remixes around it and restores the prior version', () => {
    visitStudio();
    referencePhoto();
    openRecipe({
      version: 1,
      layers: [{ effectId: 'contrast', settings: { value: 32 }, opacity: 0.4 }],
    });
    const pin = '[aria-label="Lock Contrast for remix"]';
    cy.get(pin).click().should('have.attr', 'aria-pressed', 'true');
    cy.get('[aria-label="Bookmark version"]').click();
    cy.get('[aria-label="Remix mood"]').select('neon');
    cy.contains('button', 'Remix').click();
    cy.get(pin).should('have.attr', 'aria-pressed', 'true');
    cy.get(pin).parent().contains('button', 'Contrast').click();
    cy.get('[aria-label="Contrast layer opacity"]').should('have.value', '0.4');
    cy.get('input[aria-valuetext="32"]').should('have.value', '32');
    cy.get('[aria-label="Swap versions"]').click();
    cy.get('h2').should('have.text', 'test-recipe');
    cy.get(pin).should('have.attr', 'aria-pressed', 'true');
  });
});

describe('Mix and inspect', () => {
  it('traces the sampled color through blend, tone mask and undo on a phone', () => {
    cy.viewport(390, 844);
    visitStudio();
    referencePhoto();
    openRecipe({ version: 1, layers: [{ effectId: 'invert' }] });
    assertPixel([219, 199, 143, 255]);
    cy.get('select[aria-label="Invert blend mode"]').select('multiply');
    assertPixel([31, 44, 63, 255]);
    cy.get('select[aria-label="Invert tone range"]').select('highlights');
    assertPixel([36, 56, 112, 255]);
    cy.get('button[aria-label="Undo"]').click();
    assertPixel([31, 44, 63, 255]);
    cy.contains('button', 'Inspect').click();
    cy.get('.hx-trail code')
      .should('have.length', 3)
      .then(items => {
        expect(Array.from(items, item => item.textContent)).to.deep.equal([
          '#243870',
          '#1F2C3F',
          '#1F2C3F',
        ]);
      });
    cy.get('.hx-trail button').eq(1).click();
    cy.contains('button', 'Edit layer').click();
    cy.get('dialog').should('not.exist');
    cy.get('select[aria-label="Invert blend mode"]').should('have.value', 'multiply');
    assertPixel([31, 44, 63, 255]);
  });

  it('writes an Origami kit with a real bookmark, editable blends and both rendered endpoints', () => {
    visitStudio();
    referencePhoto();
    openRecipe({ version: 1, layers: [{ effectId: 'invert', blend: 'multiply' }] });
    assertPixel([31, 44, 63, 255]);
    cy.get('[aria-label="Bookmark version"]').click();
    cy.contains('nav button', 'Mixes').click();
    cy.get('button[aria-label="Shadow ink"]').click();
    cy.get('button[aria-label="Transition"]').click();
    cy.get('select[aria-label="Start frame"]').should('have.value', 'saved');
    cy.get('.hx-playback canvas').should('be.visible');
    cy.contains('button', 'Origami kit').click();
    cy.readFile(Cypress.config('downloadsFolder') + '/imhax-origami.zip', null).then(
      async bytes => {
        const files = unzipSync(new Uint8Array(bytes));
        expect(JSON.parse(strFromU8(files['Start.json'])).layers[0].blend).to.equal('multiply');
        expect(JSON.parse(strFromU8(files['End.json'])).layers[1].tone).to.equal('shadows');
        expect(strFromU8(files['imHAX.js'])).to.include('patch.evaluate');
        for (const endpoint of ['Start.png', 'End.png']) {
          const bitmap = await createImageBitmap(new Blob([new Uint8Array(files[endpoint])]));
          expect([bitmap.width, bitmap.height]).to.deep.equal([64, 48]);
          bitmap.close();
        }
      }
    );
  });
});

it('checks full-size print detail without changing the recipe or history', () => {
  visitStudio();
  cy.viewport(320, 568);
  cy.document().then(doc => {
    const canvas = doc.createElement('canvas');
    canvas.width = 1800;
    canvas.height = 1200;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#243870';
    context.fillRect(0, 0, canvas.width, canvas.height);
    cy.get('[data-testid="file-input"]').selectFile(
      {
        contents: Cypress.Buffer.from(canvas.toDataURL().split(',')[1], 'base64'),
        fileName: 'print.png',
        mimeType: 'image/png',
      },
      { force: true }
    );
  });
  cy.contains('header', 'print.png').should('exist');
  openRecipe({ version: 1, layers: [{ effectId: 'invert' }] });
  cy.get('h2').should('have.text', 'test-recipe');
  function check(width: number, red: number) {
    cy.get<HTMLCanvasElement>(preview).should(el => {
      expect(el[0].getAttribute('aria-busy')).to.equal('false');
      expect(el[0].width).to.equal(width);
      expect(el[0].getContext('2d')!.getImageData(8, 8, 1, 1).data[0]).to.equal(red);
    });
  }
  check(1440, 219);
  cy.get('[aria-label="Full resolution preview"]').click();
  check(1800, 219);
  cy.get('.hx-controls').should(el => expect(el[0].scrollWidth).to.equal(el[0].clientWidth));
  cy.get('[aria-label="Full resolution preview"]').click();
  check(1440, 219);
  cy.get('[aria-label="Undo"]').click();
  check(1440, 36);
});
