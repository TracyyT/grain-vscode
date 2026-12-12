# Acknowledgments

## Rose surface — Paul Nylander

The rose in `packages/engine/src/shapes/rose.ts` is based on the equations from
Paul Nylander's "Rose-Shaped Parametric Surface" (21 June 2006):
<https://nylander.wordpress.com/2006/06/21/rose-shaped-parametric-surface/>

The original is a short Mathematica listing that plots the rose as a single
continuous parametric surface. Grain does not include that code. It is a new
TypeScript implementation of the published equations. Grain adds its own particle
sampling, petal-edge density, stem, sepals and leaves.

The post states no license. Grain credits the author here and in the source.
Other projects that build on the same surface credit him in the same way.
