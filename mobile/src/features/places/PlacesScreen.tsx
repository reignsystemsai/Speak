import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Image, Linking, Modal, Platform, Pressable, ScrollView,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import * as Location from 'expo-location';
import Svg, { Circle, Polyline } from 'react-native-svg';

import {
  findPlaces, formatMiles, getDrivingRoute, getPhoto, mapsDirections, phoneLink,
  type Credit, type DrivingRoute, type Place, type RouteMap,
} from './placesApi';

const RED = '#D22630';
const STARS = Array.from({ length: 62 }, (_, index) => ({
  x: ((index * 37.41) % 99).toFixed(2) + '%',
  y: ((index * 61.73) % 99).toFixed(2) + '%',
  opacity: 0.19 + ((index * 7) % 6) / 12,
}));

async function currentOrigin() {
  const permission = await Location.requestForegroundPermissionsAsync();
  if (!permission.granted) {
    throw new Error('Allow location access in Settings to find places near you.');
  }
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const { coords } = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Could not get your current location. Try again.')), 12_000);
      }),
    ]);
    return { latitude: coords.latitude, longitude: coords.longitude };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function Credits({ credits }: { credits: Credit[] }) {
  return credits.filter(credit => credit.name).map((credit, index) => (
    <Text
      key={credit.name + index}
      accessibilityRole={credit.url ? 'link' : undefined}
      onPress={credit.url ? () => void Linking.openURL(credit.url!).catch(() => {}) : undefined}
      style={styles.credit}
    >{credit.name}</Text>
  ));
}

function PlacePhoto({ photo }: { photo: Place['photo'] }) {
  const [url, setUrl] = useState('');
  const resource = photo?.resource;
  useEffect(() => {
    if (!resource) return;
    let active = true;
    getPhoto(resource).then(result => {
      if (active) setUrl(result.url);
    }).catch(() => {});
    return () => { active = false; };
  }, [resource]);
  if (!photo || !url) return null;
  return (
    <View>
      <Image accessibilityIgnoresInvertColors onError={() => setUrl('')} source={{ uri: url, cache: 'reload' }} style={styles.photo} />
      {photo.credits.length ? <View style={styles.photoCredits}><Credits credits={photo.credits} /></View> : null}
    </View>
  );
}

const googleMapsLogo = require('../../../assets/google-maps.png');

function MapPreview({ map, name }: { map: RouteMap; name: string }) {
  const first = map.points[0];
  const last = map.points.at(-1);
  if (!first || !last) return null;
  const percentage = (value: number) => (value / map.size * 100) + '%' as `${number}%`;
  const tileSize = percentage(map.tileSize);
  return (
    <View accessible accessibilityLabel={'Driving route to ' + name} style={styles.map}>
      {map.tiles.map(tile => (
        <Image
          key={tile.left + ':' + tile.top}
          source={{ uri: tile.image }}
          style={{ position: 'absolute', width: tileSize, height: tileSize, left: percentage(tile.left), top: percentage(tile.top) }}
        />
      ))}
      <Svg height="100%" width="100%" viewBox={`0 0 ${map.size} ${map.size}`} style={StyleSheet.absoluteFill}>
        <Polyline points={map.points.map(point => point.join(',')).join(' ')} fill="none" stroke={RED} strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
        <Circle cx={first[0]} cy={first[1]} r={6} fill="#fff" stroke="#241e23" strokeWidth={2} />
        <Circle cx={last[0]} cy={last[1]} r={7} fill={RED} stroke="#fff" strokeWidth={2} />
      </Svg>
      <View style={styles.mapAttribution}>
        <Image accessibilityLabel="Google Maps" source={googleMapsLogo} style={styles.logo} />
        <Text style={styles.copyright}>{map.copyright}</Text>
      </View>
    </View>
  );
}

type Props = {
  signedIn: boolean;
  onBack: () => void;
  onSignIn: () => void;
};

export function PlacesScreen({ signedIn, onBack, onSignIn }: Props) {
  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [selected, setSelected] = useState<Place | null>(null);
  const [route, setRoute] = useState<DrivingRoute | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const version = useRef(0);

  useEffect(() => () => { version.current += 1; }, []);

  async function load<T>(request: () => Promise<T>, apply: (result: T) => void) {
    const activeVersion = ++version.current;
    setBusy(true);
    setError('');
    try {
      const result = await request();
      if (version.current === activeVersion) apply(result);
    } catch (failure) {
      if (version.current === activeVersion) {
        setError(failure instanceof Error ? failure.message : 'Something went wrong. Try again.');
      }
    } finally {
      if (version.current === activeVersion) setBusy(false);
    }
  }

  function search() {
    const trimmed = query.trim();
    if (!trimmed || busy) return;
    setPlaces(null);
    void load(async () => findPlaces(trimmed, await currentOrigin()), result => setPlaces(result.places));
  }

  function openRoute(place: Place) {
    setSelected(place);
    setRoute(null);
    void load(async () => getDrivingRoute(place.id, await currentOrigin()), setRoute);
  }

  function closeOrBack() {
    version.current += 1;
    if (!selected) {
      onBack();
      return;
    }
    setBusy(false);
    setError('');
    setSelected(null);
    setRoute(null);
  }

  function openLink(url: string, fallback?: string) {
    void Linking.openURL(url).catch(() => fallback ? Linking.openURL(fallback) : Promise.reject())
      .catch(() => setError('Could not open this action on your device.'));
  }

  const phone = phoneLink(selected?.dialNumber ?? null);
  return (
    <Modal animationType="slide" onRequestClose={closeOrBack} visible>
      <LinearGradient colors={['#1c1116', '#090709', '#11090d']} style={styles.page}>
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {STARS.map((star, index) => (
            <View key={index} style={[styles.star, {
              left: star.x as `${number}%`, top: star.y as `${number}%`, opacity: star.opacity,
            }]} />
          ))}
        </View>
        <SafeAreaView style={styles.page}>
          <View style={styles.header}>
            <Pressable accessibilityLabel="Go back" accessibilityRole="button" hitSlop={10} onPress={closeOrBack} style={styles.back}>
              <Text style={styles.backText}>‹</Text>
            </Pressable>
            <Text accessibilityRole="header" style={styles.heading}>{selected ? 'Directions' : 'Speak Places'}</Text>
          </View>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            {!signedIn ? (
              <View style={[styles.glass, styles.cardBody]}>
                <Text style={styles.title}>Sign in to search nearby places</Text>
                <Pressable accessibilityRole="button" onPress={onSignIn} style={styles.primary}>
                  <Text style={styles.actionText}>Sign in</Text>
                </Pressable>
              </View>
            ) : selected ? (
              <>
                {route?.map ? <MapPreview map={route.map} name={selected.name} /> : null}
                <View style={[styles.glass, styles.cardBody]}>
                  <Text style={styles.title}>{selected.name}</Text>
                  {selected.address ? <Text style={styles.secondary}>{selected.address}</Text> : null}
                  {route && !route.map ? <Text style={styles.secondary}>Route preview unavailable. Open Maps to view the route.</Text> : null}
                  {route ? <Text style={styles.routeStats}>{Math.max(1, Math.round(route.durationSeconds / 60))} min    {formatMiles(route.distanceMeters)}</Text> : null}
                  <View style={styles.actions}>
                    <Pressable accessibilityRole="button" onPress={() => openLink(mapsDirections(selected, Platform.OS === 'ios'), mapsDirections(selected, false))} style={[styles.primary, styles.flex]}>
                      <Text style={styles.actionText}>Start</Text>
                    </Pressable>
                    {phone ? (
                      <Pressable accessibilityRole="button" onPress={() => openLink(phone)} style={[styles.outline, styles.flex]}>
                        <Text style={styles.actionText}>Call</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              </>
            ) : (
              <>
                <View style={[styles.glass, styles.searchBar]}>
                  <TextInput
                    accessibilityLabel="Search for a place"
                    maxLength={250}
                    onChangeText={setQuery}
                    onSubmitEditing={search}
                    placeholder="Restaurants near me"
                    placeholderTextColor="#bbb5b9"
                    returnKeyType="search"
                    style={[styles.input, styles.flex]}
                    value={query}
                  />
                  <Pressable accessibilityRole="button" disabled={!query.trim() || busy} onPress={search} style={styles.primary}>
                    <Text style={styles.actionText}>Search</Text>
                  </Pressable>
                </View>
                <Text style={styles.secondary}>Search uses your current location.</Text>
                {places?.map(place => (
                  <Pressable accessibilityLabel={place.name + ', view directions'} accessibilityRole="button" key={place.id} onPress={() => openRoute(place)} style={styles.glass}>
                    <PlacePhoto key={place.photo?.resource} photo={place.photo} />
                    <View style={styles.cardBody}>
                      <Text style={styles.title}>{place.name}  ›</Text>
                      <View style={styles.actions}>
                        {place.rating !== null ? <Text style={styles.meta}>★ {place.rating.toFixed(1)}</Text> : null}
                        {place.openNow !== null ? <Text style={place.openNow ? styles.open : styles.meta}>{place.openNow ? 'Open now' : 'Closed'}</Text> : null}
                        {place.distanceMeters !== null ? <Text style={styles.meta}>{formatMiles(place.distanceMeters)}</Text> : null}
                      </View>
                      {place.phone ? <Text style={styles.secondary}>{place.phone}</Text> : null}
                      {place.address ? <Text style={styles.secondary}>{place.address}</Text> : null}
                      <Credits credits={place.credits} />
                    </View>
                  </Pressable>
                ))}
                {places?.length === 0 ? <Text style={styles.secondary}>No places found. Try another search.</Text> : null}
              </>
            )}
            {busy ? <ActivityIndicator accessibilityLabel="Loading Google Maps" color={RED} size="large" /> : null}
            {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
            {places !== null && !selected ? <View style={styles.google}><Image accessibilityLabel="Google Maps" source={googleMapsLogo} style={styles.logo} /></View> : null}
          </ScrollView>
        </SafeAreaView>
      </LinearGradient>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  flex: { flex: 1 },
  star: { position: 'absolute', backgroundColor: '#fff', width: 2, height: 2, borderRadius: 1 },
  header: { minHeight: 60, alignItems: 'center', justifyContent: 'center' },
  back: { position: 'absolute', left: 16, width: 44, height: 44, alignItems: 'center', justifyContent: 'center', zIndex: 1 },
  backText: { color: '#fff', fontSize: 40, lineHeight: 43 },
  heading: { color: '#fff', fontSize: 25, fontWeight: '700' },
  content: { width: '100%', maxWidth: 640, alignSelf: 'center', padding: 18, gap: 13, paddingBottom: 34 },
  glass: { backgroundColor: 'rgba(50,43,48,0.82)', borderColor: 'rgba(255,255,255,0.24)', borderRadius: 19, borderWidth: 1, overflow: 'hidden' },
  searchBar: { padding: 6, paddingLeft: 14, flexDirection: 'row', alignItems: 'center', gap: 8 },
  input: { color: '#fff', minHeight: 44, fontSize: 16 },
  cardBody: { gap: 8, padding: 16 },
  title: { color: '#fff', fontSize: 22, fontWeight: '700' },
  secondary: { color: '#ddd7dc', fontSize: 14 },
  meta: { color: '#fff', fontSize: 14 },
  open: { color: '#ff737c', fontSize: 14, fontWeight: '600' },
  photo: { width: '100%', height: 156, backgroundColor: '#241b20' },
  photoCredits: { position: 'absolute', bottom: 0, right: 0, paddingHorizontal: 7, backgroundColor: '#20191d' },
  credit: { color: '#fff', fontSize: 12, paddingVertical: 2 },
  map: { width: '100%', aspectRatio: 1, borderRadius: 18, backgroundColor: '#151316', overflow: 'hidden' },
  routeStats: { color: '#fff', fontSize: 25, fontWeight: '700', marginVertical: 7 },
  actions: { flexDirection: 'row', gap: 12, flexWrap: 'wrap' },
  primary: { backgroundColor: RED, borderRadius: 12, paddingHorizontal: 14, minHeight: 45, justifyContent: 'center', alignItems: 'center' },
  outline: { borderColor: '#fff', borderWidth: 1, borderRadius: 12, minHeight: 45, justifyContent: 'center', alignItems: 'center' },
  actionText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  error: { color: '#ff9ca1', fontSize: 15 },
  google: { alignSelf: 'flex-end', paddingHorizontal: 10, paddingTop: 10, paddingBottom: 5 },
  logo: { width: 98, height: 18, resizeMode: 'contain' },
  copyright: { color: '#fff', fontSize: 10, flexShrink: 1 },
  mapAttribution: { position: 'absolute', bottom: 0, left: 0, right: 0, flexDirection: 'row', gap: 10, alignItems: 'center', backgroundColor: 'rgba(15,13,16,0.92)', paddingHorizontal: 10, paddingTop: 10, paddingBottom: 5 },
});
