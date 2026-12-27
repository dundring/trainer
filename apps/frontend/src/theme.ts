import { extendTheme, withDefaultColorScheme } from '@chakra-ui/react';

const theme = extendTheme(
  {
    config: {
      initialColorMode: 'dark',
    },
    colors: {
      gray: {
        100: '#fafafa',
        200: '#eeeeee',
        300: '#e0e0e0',
        400: '#bdbdbd',
        500: '#9e9e9e',
        700: '#424242',
        // NOTE: 800 (the dark background) and 900 (the bars) are Mantine's
        // dark-7 and dark-8, so trainer's background matches web's. A step
        // towards moving trainer to Mantine.
        800: '#242424',
        900: '#1f1f1f',
      },
    },
  },
  withDefaultColorScheme({ colorScheme: 'gray' })
);

export default theme;
