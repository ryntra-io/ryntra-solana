import { Redirect } from 'expo-router'

/** An address the app does not know is the city: there is no other place. */
export default function NotFound() {
  return <Redirect href="/" />
}
