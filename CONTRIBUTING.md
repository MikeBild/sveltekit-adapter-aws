Use Node.js 24 and the Yarn version declared in package.json.

```sh
corepack yarn install --immutable
npm test
```

The tests build a SvelteKit application, invoke the generated Lambda bundle and synthesize CloudFormation locally. They require no AWS credentials. Include a regression test with changes to routing, packaging or deployment configuration.
